package app.routerhome;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.RouteInfo;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.net.ConnectException;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URL;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Keeps the app on the router's own WiFi or cable. Without this, Android sends
 * the app's traffic to mobile data as soon as the WiFi has no internet: just
 * when the router is needed most. Only networks where the router is really a
 * neighbour are used, so a router reached through Tailscale or another VPN
 * still goes the normal way. The whole app shares one choice: the last router
 * that was opened.
 */
final class HomeNet {
	private final ConnectivityManager cm;
	/* every WiFi and cable network the phone is on, with or without internet */
	private final Map<Network, LinkProperties> nets = new ConcurrentHashMap<>();
	private final String host;
	private volatile InetAddress ip;
	private volatile Network bound;

	private final ConnectivityManager.NetworkCallback watch = new ConnectivityManager.NetworkCallback() {
		@Override
		public void onLinkPropertiesChanged(Network n, LinkProperties p) {
			nets.put(n, p);
			choose();
		}

		@Override
		public void onLost(Network n) {
			nets.remove(n);
			choose();
		}
	};

	/** addr: as saved, with or without a port. */
	HomeNet(Context ctx, String addr) {
		cm = (ConnectivityManager) ctx.getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
		host = Routers.host(addr);
		ip = literal(host);
		// known at once, so the first page already goes the right way
		for (Network n : cm.getAllNetworks()) {
			NetworkCapabilities c = cm.getNetworkCapabilities(n);
			LinkProperties p = cm.getLinkProperties(n);
			if (c == null || p == null || c.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) continue;
			if (c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || c.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) nets.put(n, p);
		}
		choose();
		try {
			cm.registerNetworkCallback(new NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
					.addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET).build(), watch);
		} catch (RuntimeException ignored) { }
	}

	void close() {
		try { cm.unregisterNetworkCallback(watch); } catch (RuntimeException ignored) { }
		// another router's screen may have made its own choice meanwhile
		if (bound != null && bound.equals(cm.getBoundNetworkForProcess())) cm.bindProcessToNetwork(null);
		bound = null;
	}

	private synchronized void choose() {
		Network best = null;
		for (Map.Entry<Network, LinkProperties> e : nets.entrySet()) if (neighbour(e.getValue(), ip)) best = e.getKey();
		// a name like "openwrt.lan": only the router itself knows it, so ask it on the WiFi (off the main thread)
		if (best == null && ip == null && !nets.isEmpty()) resolve();
		if (best == null ? bound == null : best.equals(bound)) return;
		if (cm.bindProcessToNetwork(best)) bound = best;
	}

	private volatile boolean resolving;

	private void resolve() {
		if (resolving) return;
		resolving = true;
		new Thread(() -> {
			for (Map.Entry<Network, LinkProperties> e : nets.entrySet()) {
				try {
					InetAddress a = e.getKey().getByName(host);
					if (neighbour(e.getValue(), a)) { ip = a; break; }
				} catch (IOException ignored) { }
			}
			resolving = false;
			if (ip != null) choose();
		}).start();
	}

	/** Is this address on the network's own range? */
	private static boolean neighbour(LinkProperties p, InetAddress a) {
		if (a == null) return false;
		for (LinkAddress l : p.getLinkAddresses()) {
			byte[] x = l.getAddress().getAddress(), y = a.getAddress();
			if (x.length != y.length) continue;
			int bits = l.getPrefixLength();
			if (bits == 0) continue;
			boolean same = true;
			for (int i = 0; i < x.length && same; i++) {
				int left = bits - i * 8, mask = left >= 8 ? 0xff : left <= 0 ? 0 : (0xff << (8 - left)) & 0xff;
				same = (x[i] & mask) == (y[i] & mask);
			}
			if (same) return true;
		}
		return false;
	}

	private static InetAddress literal(String h) {
		if (h == null || !(h.matches("[0-9.]+") || h.contains(":"))) return null;
		try { return InetAddress.getByName(h); } catch (IOException e) { return null; }
	}

	/* ---------------- why doesn't the router answer? ---------------- */

	/**
	 * Looks for the reason, off the main thread (a few seconds at most):
	 * {why: "nowifi" | "othernet" | "moved" | "web" | "silent" | "vpn" | "far", gw?, at?}
	 * "at" is an address where a Router Home does answer.
	 */
	JSONObject why(String addr) {
		JSONObject o = new JSONObject();
		try {
			InetAddress a = ip;
			boolean near = false;
			Set<String> gws = new LinkedHashSet<>();
			Network via = null;
			for (Map.Entry<Network, LinkProperties> e : nets.entrySet()) {
				if (neighbour(e.getValue(), a)) { near = true; via = e.getKey(); }
				for (RouteInfo r : e.getValue().getRoutes())
					if (r.isDefaultRoute() && r.getGateway() instanceof Inet4Address && !r.getGateway().isAnyLocalAddress()) gws.add(r.getGateway().getHostAddress());
			}
			if (a != null && a.getAddress().length == 4 && (a.getAddress()[0] & 0xff) == 100 && (a.getAddress()[1] & 0xc0) == 64) return o.put("why", "vpn");
			if (nets.isEmpty()) return o.put("why", "nowifi");
			// does another address, the way out of this WiFi, have a Router Home?
			for (Network n : nets.keySet()) for (String g : gws) if (!g.equals(host) && hasPage(n, g)) return o.put("why", near ? "moved" : "othernet").put("gw", g).put("at", g);
			if (!near) return o.put("why", a == null ? "far" : "othernet").put("gw", gws.isEmpty() ? "" : gws.iterator().next());
			return o.put("why", refused(via, a) ? "web" : "silent");
		} catch (JSONException e) {
			return o;
		}
	}

	private static boolean hasPage(Network n, String g) {
		HttpURLConnection c = null;
		try {
			c = (HttpURLConnection) n.openConnection(new URL("http://" + g + "/home/icons/icon-192.png"));
			c.setConnectTimeout(2500);
			c.setReadTimeout(2500);
			c.setInstanceFollowRedirects(false);
			String t = c.getContentType();
			return c.getResponseCode() == 200 && t != null && t.startsWith("image/");
		} catch (IOException e) {
			return false;
		} finally {
			if (c != null) c.disconnect();
		}
	}

	/** The router is there, but no web page listens: it says "no" at once instead of nothing. */
	private static boolean refused(Network n, InetAddress a) {
		try (Socket s = new Socket()) {
			if (n != null) n.bindSocket(s);
			s.connect(new InetSocketAddress(a, 80), 3000);
			return true;	// it does listen now: busy or starting
		} catch (ConnectException e) {
			String m = String.valueOf(e.getMessage());
			return m.contains("ECONNREFUSED") || m.contains("refused");
		} catch (IOException e) {
			return false;
		}
	}
}
