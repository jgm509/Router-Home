package app.routerhome;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.wifi.WifiInfo;
import android.net.wifi.WifiManager;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.net.ConnectException;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * Looks from the phone: does a router answer (the dots in the list), and is it
 * the phone, the WiFi or the line when something is slow. Never on the main thread.
 */
final class Probe {
	private Probe() { }

	/** WiFi and cable first (a WiFi without internet isn't Android's choice), then whatever the phone uses. */
	private static List<Network> networks(Context c) {
		ConnectivityManager cm = c.getSystemService(ConnectivityManager.class);
		List<Network> l = new ArrayList<>();
		for (Network n : cm.getAllNetworks()) {
			NetworkCapabilities k = cm.getNetworkCapabilities(n);
			if (k != null && !k.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
					&& (k.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || k.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))) l.add(n);
		}
		Network d = cm.getActiveNetwork();
		if (d != null && !l.contains(d)) l.add(d);
		return l;
	}

	/** {code, text} of a small page; code 0: refused, -1: no answer. */
	private static Object[] get(Network n, String url) {
		HttpURLConnection h = null;
		try {
			h = (HttpURLConnection) n.openConnection(new URL(url));
			h.setConnectTimeout(2500);
			h.setReadTimeout(2500);
			h.setUseCaches(false);
			h.setInstanceFollowRedirects(false);
			int code = h.getResponseCode();
			String to = h.getHeaderField("Location");
			if (code >= 301 && code <= 308 && to != null && to.startsWith("https://") && url.endsWith("/id.txt")) {
				// a router that only speaks HTTPS: its name file isn't a secret
				h.disconnect();
				h = (HttpURLConnection) n.openConnection(new URL("https" + url.substring(4)));
				Secure.any(h);
				h.setConnectTimeout(2500);
				h.setReadTimeout(2500);
				h.setUseCaches(false);
				code = h.getResponseCode();
			}
			byte[] b = new byte[64];
			int len = 0;
			if (code == 200) try (InputStream in = h.getInputStream()) {
				int k;
				while (len < b.length && (k = in.read(b, len, b.length - len)) > 0) len += k;
			}
			return new Object[] { code, new String(b, 0, len, StandardCharsets.UTF_8).trim() };
		} catch (ConnectException e) {
			String m = String.valueOf(e.getMessage());
			return new Object[] { m.contains("ECONNREFUSED") || m.contains("refused") ? 0 : -1, "" };
		} catch (IOException e) {
			return new Object[] { -1, "" };
		} finally {
			if (h != null) h.disconnect();
		}
	}

	/** Router Home's name file at this address over the network in use: the name, "" when it's another page, null: no answer. */
	static String idAt(String base) {
		HttpURLConnection h = null;
		try {
			h = (HttpURLConnection) new URL(base + "/home/id.txt").openConnection();
			Secure.any(h);
			h.setConnectTimeout(2500);
			h.setReadTimeout(2500);
			h.setUseCaches(false);
			h.setInstanceFollowRedirects(false);
			if (h.getResponseCode() != 200) return "";
			byte[] b = new byte[64];
			int len = 0, k;
			try (InputStream in = h.getInputStream()) {
				while (len < b.length && (k = in.read(b, len, b.length - len)) > 0) len += k;
			}
			String s = new String(b, 0, len, StandardCharsets.UTF_8).trim();
			return isTag(s) ? s : "";
		} catch (IOException | RuntimeException e) {
			return null;
		} finally {
			if (h != null) h.disconnect();
		}
	}

	private static boolean isTag(String s) {
		return s.matches("[0-9a-f]{16}");
	}

	/**
	 * "on"     this router answers
	 * "other"  another router has the same address here
	 * "unsure" something answers, but another saved router has the same address and this one was never opened
	 * "web"    the router is there, its page isn't
	 * "off"    no answer
	 */
	static String state(Context c, Routers store, String id) {
		JSONObject r = store.get(id);
		if (r == null) return "off";
		String known = store.tag(id), found = "off";
		for (Network n : networks(c)) {
			Object[] a = get(n, "http://" + r.optString("addr") + "/home/id.txt");
			int code = (Integer) a[0];
			String tag = (String) a[1];
			if (code > 0) {
				if (known != null && known.equals(tag)) {
					// two entries at one address with the same name: one was opened while the other router was on
					String t = twin(store, id, r.optString("addr"), tag);
					if (t == null) return "on";
					boolean mine = Alerts.on(c, id), theirs = Alerts.on(c, t);
					if (mine == theirs) { store.setTag(id, null); store.setTag(t, null); found = "unsure"; continue; }
					// the alerts were set up on the real one
					if (mine) { store.setTag(t, null); return "on"; }
					store.setTag(id, null);
					found = "other";
					continue;
				}
				if (known != null && isTag(tag)) { found = "other"; continue; }
				String who = shared(store, id, r.optString("addr"), tag);
				if (who.equals("on")) return "on";
				found = who;
			} else if (code == 0 && found.equals("off")) found = "web";
		}
		return found;
	}

	/** This router has no known name yet: is the one that answers perhaps another saved router with the same address? */
	private static String shared(Routers store, String id, String addr, String tag) {
		JSONArray a = store.all();
		boolean twin = false;
		for (int i = 0; i < a.length(); i++) {
			JSONObject o = a.optJSONObject(i);
			if (o == null || o.optString("id").equals(id)) continue;
			// the same router saved twice with different addresses, at home and over a VPN, is fine
			if (!o.optString("addr").equalsIgnoreCase(addr)) continue;
			if (isTag(tag) && tag.equals(store.tag(o.optString("id")))) return "other";
			twin = true;
		}
		return twin ? "unsure" : "on";
	}

	/** Another saved router with this address that is known by this name; null when there is none. */
	private static String twin(Routers store, String id, String addr, String tag) {
		JSONArray a = store.all();
		for (int i = 0; i < a.length(); i++) {
			JSONObject o = a.optJSONObject(i);
			if (o != null && !o.optString("id").equals(id) && o.optString("addr").equalsIgnoreCase(addr) && tag.equals(store.tag(o.optString("id"))))
				return o.optString("id");
		}
		return null;
	}

	/**
	 * Remembers which router this is, once the app has signed in to it. When it is
	 * already known as another saved one: {that one's id, the name}, to ask about.
	 */
	static String[] learn(Context c, Routers store, String id) {
		JSONObject r = store.get(id);
		if (r == null) return null;
		for (Network n : networks(c)) {
			Object[] a = get(n, "http://" + r.optString("addr") + "/home/id.txt");
			if ((Integer) a[0] == 200 && isTag((String) a[1])) {
				String tag = (String) a[1], t = twin(store, id, r.optString("addr"), tag);
				if (t != null) return new String[] { t, tag };
				store.setTag(id, tag);
				return null;
			}
			if ((Integer) a[0] > 0) return null;
		}
		return null;
	}

	/* ---------------- phone, WiFi or line? ---------------- */

	interface Step { void at(String name); }

	/** Ten quick connections: {n, ok, ms (middle), max}. A refused one is an answer too. */
	private static JSONObject knock(Network n, String host, int port) throws JSONException {
		List<Long> ms = new ArrayList<>();
		int tries = 10;
		for (int i = 0; i < tries; i++) {
			long t = System.nanoTime();
			boolean ok = false;
			try (Socket s = new Socket()) {
				n.bindSocket(s);
				s.connect(new InetSocketAddress(n.getByName(host), port), 1500);
				ok = true;
			} catch (SocketTimeoutException e) {
				ok = false;
			} catch (ConnectException e) {
				ok = String.valueOf(e.getMessage()).contains("ECONNREFUSED");
			} catch (IOException ignored) { }
			if (ok) ms.add((System.nanoTime() - t) / 1000000);
			else if (i == 2 && ms.isEmpty()) { tries = 3; break; }	// nothing there: don't wait for all ten
			try { Thread.sleep(120); } catch (InterruptedException e) { break; }
		}
		java.util.Collections.sort(ms);
		JSONObject o = new JSONObject().put("n", tries).put("ok", ms.size());
		if (!ms.isEmpty()) o.put("ms", ms.get(ms.size() / 2)).put("max", ms.get(ms.size() - 1));
		return o;
	}

	@SuppressWarnings("deprecation")
	private static WifiInfo wifi(Context c, NetworkCapabilities k) {
		if (Build.VERSION.SDK_INT >= 31 && k.getTransportInfo() instanceof WifiInfo) return (WifiInfo) k.getTransportInfo();
		WifiManager w = c.getApplicationContext().getSystemService(WifiManager.class);
		return w == null ? null : w.getConnectionInfo();
	}

	/** Only measures; routers.html says what it means. */
	static JSONObject phone(Context c, Routers store, String id, Step step) {
		JSONObject o = new JSONObject();
		try {
			ConnectivityManager cm = c.getSystemService(ConnectivityManager.class);
			Network w = null;
			NetworkCapabilities wk = null;
			for (Network n : cm.getAllNetworks()) {
				NetworkCapabilities k = cm.getNetworkCapabilities(n);
				if (k == null) continue;
				if (k.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) continue;
				if (k.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || k.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) {
					w = n;
					wk = k;
				} else if (k.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) o.put("mobile", true);
			}
			// only a VPN this app's traffic really goes through: Android also lists others, such as one of another user profile
			Network now = cm.getActiveNetwork();
			NetworkCapabilities nk = now == null ? null : cm.getNetworkCapabilities(now);
			if (nk != null && nk.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) o.put("vpn", true);
			o.put("wifi", w != null);
			if (w == null) return o;
			if (wk.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
				WifiInfo i = wifi(c, wk);
				if (i != null && i.getRssi() > -127 && i.getRssi() < 0)
					o.put("rssi", i.getRssi()).put("speed", i.getLinkSpeed()).put("mhz", i.getFrequency());
			} else o.put("cable", true);
			LinkProperties p = cm.getLinkProperties(w);
			if (p != null && p.getPrivateDnsServerName() != null) o.put("dns", p.getPrivateDnsServerName());
			JSONObject r = store.get(id);
			if (r != null) {
				step.at("router");
				String a = r.optString("addr");
				Uri80 u = Uri80.of(a);
				o.put("router", knock(w, u.host, u.port));
			}
			step.at("line");
			JSONObject l = knock(w, "1.1.1.1", 443);
			if (l.optInt("ok") == 0) l = knock(w, "8.8.8.8", 443);
			o.put("line", l);
			step.at("names");
			JSONArray names = new JSONArray();
			for (String h : new String[] { "www.wikipedia.org", "openwrt.org" }) {
				long t = System.nanoTime();
				boolean ok;
				try { ok = w.getAllByName(h).length > 0; } catch (IOException e) { ok = false; }
				names.put(new JSONObject().put("ok", ok).put("ms", (System.nanoTime() - t) / 1000000));
			}
			o.put("names", names);
		} catch (JSONException | RuntimeException ignored) { }
		return o;
	}

	private static final class Uri80 {
		final String host;
		final int port;

		private Uri80(String h, int p) { host = h; port = p; }

		static Uri80 of(String addr) {
			android.net.Uri u = android.net.Uri.parse("http://" + addr);
			return new Uri80(Routers.host(addr), u.getPort() > 0 ? u.getPort() : 80);
		}
	}
}
