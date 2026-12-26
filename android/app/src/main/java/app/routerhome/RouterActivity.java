package app.routerhome;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.webkit.ScriptHandler;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Collections;

/**
 * One router's Router Home (https://<router>/home/, or http when the router has no
 * certificate). With a saved password the
 * app signs in first and hands the session to the page, so the sign-in screen
 * is skipped.
 */
public class RouterActivity extends Activity {
	private static final int PICK_FILE = 1;
	private static final String OFFLINE = "file:///android_asset/offline.html";

	private WebView web;
	private Routers store;
	private boolean asked;
	private String id, name, addr, user, home;
	/** The router's certificate; null: plain http. */
	private volatile String cert;
	private int turn;
	private ValueCallback<Uri[]> upload;
	private ScriptHandler pageScript;
	private boolean clearHistory;
	private HomeNet net;

	@Override
	protected void onCreate(Bundle state) {
		super.onCreate(state);
		store = new Routers(this);
		id = getIntent().getStringExtra("id");
		JSONObject r = id == null ? null : store.get(id);
		if (r == null) { finish(); return; }
		name = r.optString("name");
		addr = r.optString("addr");
		user = r.optString("user", "root");
		setTitle(name);
		net = new HomeNet(this, addr);	// stay on the router's WiFi, also when it has no internet

		web = Web.make(this);
		web.addJavascriptInterface(new Bridge(), "RouterHomeApp");
		web.setWebViewClient(new Client());
		web.setWebChromeClient(new Chrome());
		// Always sign in fresh, even when Android recreates this screen after
		// killing the app in the background: restoring the old page skipped the
		// page scripts (signing out didn't go back to the list) and the session
		// handed to the page was gone with the app, so it showed the sign-in.
		signInAndLoad();
	}

	@Override
	public void onBackPressed() {
		String url = web.getUrl();
		if (url != null && !url.startsWith(OFFLINE) && web.canGoBack()) web.goBack();
		else finish();
	}

	/* ---------------- signing in ---------------- */

	/* A random key, only written into the scripts that run in this router's
	 * own pages: the bridge hands out a session or the password only to a
	 * caller that knows it, never to another page opened in this view. */
	private final String key = java.util.UUID.randomUUID().toString();
	private volatile boolean warned;

	private String base() {
		return (cert == null ? "http://" : "https://") + addr;
	}

	/** Finds out how this router is reached first: with its certificate, or without one. */
	private void signInAndLoad() {
		final int t = ++turn;
		new Thread(() -> {
			String saved = store.cert(id), host = Routers.host(addr);
			boolean port = !addr.equalsIgnoreCase(host) && !addr.endsWith("]");	// an address with a port of its own: as typed
			String seen = port ? null : Secure.look(host.replace("[", "").replace("]", ""), 2500);
			String plain = seen != null && seen.equals(saved) ? "" : Probe.idAt("http://" + addr);
			// port 443 may belong to something else: it has to be the same Router Home
			boolean same = seen != null && saved == null && isHome("https://" + addr, plain);
			runOnUiThread(() -> {
				if (isDestroyed() || t != turn) return;
				if (seen != null && seen.equals(saved)) open(saved);
				else if (saved == null) {
					if (same) store.setCert(id, seen);
					open(same ? seen : null);
				} else if (seen != null) changed(seen, "This router shows another certificate than before",
						"That is normal after a new firmware or a factory reset. If you did neither, someone else may be answering in its place: then don't go on.", "Trust it");
				else if (plain != null) changed(null, "The safe connection is gone",
						name + " answers, but no longer over HTTPS. That is normal after a factory reset, or when HTTPS was turned off. Without it, your password travels readable over this WiFi.", "Open without");
				else open(saved);	// it doesn't answer at all: the offline page says why
			});
		}).start();
	}

	/** Is Router Home there too? "plain" is what the same address says over http. */
	private static boolean isHome(String base, String plain) {
		String s = Probe.idAt(base);
		return s != null && !s.isEmpty() && (plain == null || plain.isEmpty() || plain.equals(s));
	}

	private void changed(String fp, String title, String text, String yes) {
		new Sheet(this, title, text).show(yes, true, "Go back", ok -> {
			if (!ok) { finish(); return; }
			store.setCert(id, fp);
			open(fp);
		});
	}

	private void open(String fp) {
		cert = fp;
		home = base() + "/home/";
		// links to things at home that only speak http still open
		web.getSettings().setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
		pageScripts();
		load();
	}

	/** Saves the new address and opens the router there. */
	private void moveTo(String a) {
		try {
			JSONObject r = store.get(id);
			if (r == null) return;
			boolean named = !r.optString("name").equals(addr);
			r = new JSONObject(r.toString()).put("addr", a);
			if (!named) r.put("name", a);
			store.save(r);
			name = r.optString("name");
			addr = a;
			setTitle(name);
			net.close();
			net = new HomeNet(this, addr);
			signInAndLoad();
		} catch (org.json.JSONException ignored) { }
	}

	private void load() {
		clearHistory = true;
		// from an alert: the page it is about (once; "Try again" on the offline page still leads there)
		String p = getIntent().getStringExtra("page");
		web.loadUrl(p == null || p.isEmpty() ? home : home + "#/" + p);
	}

	/** One ubus call: its "result" array, or null if the router didn't answer. */
	private JSONArray ubus(String sid, String object, String method, JSONObject args) {
		HttpURLConnection c = null;
		try {
			JSONObject body = new JSONObject();
			body.put("jsonrpc", "2.0");
			body.put("id", 1);
			body.put("method", "call");
			body.put("params", new JSONArray().put(sid).put(object).put(method).put(args));
			c = (HttpURLConnection) new URL(base() + "/ubus").openConnection();
			Secure.pin(c, cert);
			c.setConnectTimeout(4000);
			c.setReadTimeout(8000);
			c.setDoOutput(true);
			c.setRequestMethod("POST");
			c.setRequestProperty("Content-Type", "application/json");
			try (OutputStream o = c.getOutputStream()) {
				o.write(body.toString().getBytes(StandardCharsets.UTF_8));
			}
			if (c.getResponseCode() != 200) return null;
			String text;
			try (InputStream in = c.getInputStream()) {
				text = new String(readAll(in), StandardCharsets.UTF_8);
			}
			JSONObject r = new JSONObject(text);
			JSONArray res = r.optJSONArray("result");
			// an unknown or expired session is a JSON-RPC error, not a result
			return res != null ? res : new JSONArray().put(r.has("error") ? 6 : -1);
		} catch (Exception e) {
			return null;
		} finally {
			if (c != null) c.disconnect();
		}
	}

	/** ubus session login: the session id, "" if the router said no, null if it didn't answer. */
	private String login(String pw) {
		try {
			JSONObject p = new JSONObject();
			p.put("username", user);
			p.put("password", pw);
			p.put("timeout", 3600);
			JSONArray res = ubus("00000000000000000000000000000000", "session", "login", p);
			if (res == null) return null;
			JSONObject data = res.optInt(0, -1) == 0 ? res.optJSONObject(1) : null;
			return data != null ? data.optString("ubus_rpc_session", "") : "";
		} catch (Exception e) {
			return null;
		}
	}

	/** Whether a session is still good (it isn't after rpcd restarts or it times out). */
	private boolean alive(String sid) {
		JSONArray res = ubus(sid, "session", "access", new JSONObject());
		return res != null && res.optInt(0, -1) == 0;
	}

	/* Scripts that run in this router's pages before their own scripts:
	 * - Router Home (/home): signing out (ubus session.destroy) goes back to
	 *   the router list; and with a saved password, every page load gets a
	 *   good session: the page's own if it still works, else a fresh one. So
	 *   coming back from LuCI, or after rpcd restarted, needs no sign-in.
	 * - LuCI (/cgi-bin/luci), only if the router is set to: its sign-in form
	 *   is filled in and sent with the saved password. Not after signing out
	 *   of LuCI, and at most once every 30 seconds (a wrong password would
	 *   otherwise loop). */
	private static final String SIGNOUT_HOOK = "(function(){var f=window.fetch;window.fetch=function(u,o){"
			+ "try{if(o&&typeof o.body==='string'&&o.body.indexOf('\"session\",\"destroy\"')>0&&window.RouterHomeApp)"
			+ "setTimeout(function(){RouterHomeApp.signedOut()},300)}catch(e){}return f.apply(this,arguments)}})();";

	private void pageScripts() {
		if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return;
		if (pageScript != null) pageScript.remove();
		String k = Web.js(key);
		String js = "(function(){var K=" + k + ",p=location.pathname;if(!window.RouterHomeApp)return;"
				+ "if(p.indexOf('/home')===0){" + SIGNOUT_HOOK
				// http and https pages don't share their storage: the colors come along
				+ "try{if(localStorage.getItem('home-theme')===null)localStorage.setItem('home-theme'," + Web.js(Theme.mode(this)) + ");"
				+ "if(localStorage.getItem('home-accent')===null)localStorage.setItem('home-accent'," + Web.js(Theme.accent(this)) + ")}catch(e){}"
				+ "try{var s=RouterHomeApp.session(K,sessionStorage.getItem('home-sid')||'');if(s)sessionStorage.setItem('home-sid',s)}catch(e){}"
				+ "}else if(p.indexOf('/cgi-bin/luci')===0){"
				+ "try{if(/\\/logout/.test(p)){sessionStorage.setItem('app-luci-out','1');return}}catch(e){}"
				+ "document.addEventListener('DOMContentLoaded',function(){try{"
				+ "var f=document.querySelector('input[name=luci_password]');if(!f||sessionStorage.getItem('app-luci-out'))return;"
				+ "var t=+sessionStorage.getItem('app-luci-try')||0;if(Date.now()-t<30000)return;"
				+ "var c=JSON.parse(RouterHomeApp.luci(K)||'null');if(!c)return;"
				+ "sessionStorage.setItem('app-luci-try',String(Date.now()));"
				+ "var u=document.querySelector('input[name=luci_username]');if(u)u.value=c.user;"
				+ "f.value=c.pw;(f.form||document.forms[0]).submit()}catch(e){}})}"
				+ "})();";
		try {
			pageScript = WebViewCompat.addDocumentStartJavaScript(web, js, Collections.singleton(base()));
		} catch (IllegalArgumentException e) {
			pageScript = null;	// an address the origin rules don't accept: sign in by hand
		}
	}

	private static byte[] readAll(InputStream in) throws java.io.IOException {
		java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream();
		byte[] buf = new byte[8192];
		int n;
		while ((n = in.read(buf)) > 0) {
			b.write(buf, 0, n);
			if (b.size() > 65536) break;
		}
		return b.toByteArray();
	}

	/* Router Home keeps its theme in the page's storage: copy it, so the
	 * bars and the app's own screens use the same colors */
	private void readTheme() {
		String url = web.getUrl();
		if (url == null || !url.startsWith("http")) return;
		web.evaluateJavascript(Theme.READ, v -> {
			if (Theme.save(this, v)) Web.retheme(this, web);
		});
	}

	/** Two saved routers share this address, and this one is known as the other. Asked once each time the screen opens. */
	private void whichOne(String other, String tag) {
		JSONObject a = store.get(id), b = store.get(other);
		if (asked || a == null || b == null) return;
		asked = true;
		String me = a.optString("name"), it = b.optString("name");
		new Sheet(this, "Which router is this?", "You opened " + me + ", but the app knows the router that answers here as " + it + ". Both have the same address.")
				.show("It's " + me, false, "It's " + it, yes -> {
					if (!yes) return;
					store.setTag(other, null);
					store.setTag(id, tag);
					Alerts.offer(this, store, id, false, this::phonesChanged);
				});
	}

	private void phonesChanged() {
		if (!isDestroyed()) web.evaluateJavascript("window.phonesChanged&&phonesChanged()", null);
	}

	@Override
	protected void onPause() {
		if (web != null) readTheme();
		super.onPause();
	}

	/* ---------------- web view ---------------- */

	private final class Client extends WebViewClient {
		@Override
		public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
			Uri u = req.getUrl();
			if ("file".equals(u.getScheme()) || Web.isLocal(u) || addr.equalsIgnoreCase(u.getAuthority())) return false;
			Web.openExternal(RouterActivity.this, u);
			return true;
		}

		@Override
		public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
			if (!req.isForMainFrame() || "file".equals(req.getUrl().getScheme())) return;
			v.loadUrl(OFFLINE + "#" + Uri.encode(name + "\n" + addr));
		}

		/** Only this router's own certificate, never "go on anyway". */
		@Override
		public void onReceivedSslError(WebView v, SslErrorHandler h, SslError e) {
			String fp = cert;
			if (fp != null && fp.equals(Secure.fingerprint(e.getCertificate()))) h.proceed();
			else h.cancel();
		}

		@Override
		public void onPageFinished(WebView v, String url) {
			if (url == null || !url.startsWith("http")) return;
			if (clearHistory) {
				clearHistory = false;
				v.clearHistory();
			}
			readTheme();
		}
	}

	private final class Chrome extends WebChromeClient {
		@Override
		public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams params) {
			if (upload != null) upload.onReceiveValue(null);
			upload = cb;
			Intent i = new Intent(Intent.ACTION_GET_CONTENT);
			i.addCategory(Intent.CATEGORY_OPENABLE);
			i.setType("*/*");
			try {
				startActivityForResult(Intent.createChooser(i, null), PICK_FILE);
				return true;
			} catch (ActivityNotFoundException e) {
				upload = null;
				return false;
			}
		}
	}

	@Override
	protected void onActivityResult(int req, int result, Intent data) {
		if (req == PICK_FILE) {
			if (upload != null) upload.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
			upload = null;
			return;
		}
		super.onActivityResult(req, result, data);
	}

	@Override
	protected void onDestroy() {
		if (net != null) net.close();
		if (web != null) {
			// detach first: destroying a web view still on screen is refused
			if (web.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) web.getParent()).removeView(web);
			web.destroy();
		}
		super.onDestroy();
	}

	/** window.RouterHomeApp: in Router Home's pages and the offline page. */
	private final class Bridge {
		/** Saves a file (base64) to Downloads; Router Home uses it for backups. */
		@JavascriptInterface
		public boolean saveFile(String fileName, String mime, String b64) {
			try {
				byte[] data = Base64.decode(b64, Base64.DEFAULT);
				ContentValues v = new ContentValues();
				v.put(MediaStore.MediaColumns.DISPLAY_NAME, fileName);
				v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
				v.put(MediaStore.MediaColumns.RELATIVE_PATH, "Download/");
				ContentResolver cr = getContentResolver();
				Uri u = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
				if (u == null) return false;
				try (OutputStream o = cr.openOutputStream(u)) {
					if (o == null) return false;
					o.write(data);
				}
				return true;
			} catch (Exception e) {
				return false;
			}
		}

		/** A working Router Home session for this router ("" if none can be had). */
		@JavascriptInterface
		public String session(String k, String current) {
			if (!key.equals(k)) return "";
			String pw = store.password(id);
			if (pw == null) return "";
			if (current != null && !current.isEmpty() && alive(current)) return current;
			String sid = login(pw);
			if (sid != null && sid.isEmpty() && !warned) {
				warned = true;
				runOnUiThread(() -> Toast.makeText(RouterActivity.this,
						"The saved password didn't work. Sign in, then update it in the router list.", Toast.LENGTH_LONG).show());
			}
			return sid == null ? "" : sid;
		}

		/** {user, pw} for LuCI's sign-in, if this router is set to sign in to LuCI by itself. */
		@JavascriptInterface
		public String luci(String k) {
			if (!key.equals(k)) return "";
			JSONObject r = store.get(id);
			String pw = store.password(id);
			if (r == null || !r.optBoolean("luciAuto") || pw == null) return "";
			try {
				return new JSONObject().put("user", user).put("pw", pw).toString();
			} catch (Exception e) {
				return "";
			}
		}

		/** Signed out of Router Home: back to the router list. */
		@JavascriptInterface
		public void signedOut() {
			runOnUiThread(RouterActivity.this::finish);
		}

		/**
		 * The router got another address (Router Home changed it, or it was found
		 * on this WiFi). Always asks: the saved password goes to that address.
		 */
		@JavascriptInterface
		public void moved(String to) {
			String a = Routers.cleanAddr(to);
			if (a.isEmpty() || a.equalsIgnoreCase(addr) || !Web.isLocal(Uri.parse("http://" + a))) return;
			runOnUiThread(() -> {
				if (isFinishing()) return;
				new Sheet(RouterActivity.this, "Use the new address?", name + " was at " + addr + ". From now on, the app opens it at " + a + " and signs in there.")
						.show("Use " + a, false, yes -> { if (yes) moveTo(a); });
			});
		}

		/** For the offline page: starts looking; the answer goes to window.whyResult(…). */
		@JavascriptInterface
		public void why() {
			new Thread(() -> {
				HomeNet n = net;
				JSONObject o = n == null ? new JSONObject() : n.why(addr);
				runOnUiThread(() -> {
					String url = web == null ? null : web.getUrl();
					if (url != null && url.startsWith(OFFLINE)) web.evaluateJavascript("window.whyResult&&whyResult(" + o + ")", null);
				});
			}).start();
		}

		/** The phone's WiFi settings. */
		@JavascriptInterface
		public void wifi() {
			runOnUiThread(() -> {
				try {
					startActivity(new Intent(android.provider.Settings.ACTION_WIFI_SETTINGS));
				} catch (ActivityNotFoundException ignored) { }
			});
		}

		@JavascriptInterface
		public void retry() {
			runOnUiThread(RouterActivity.this::signInAndLoad);
		}

		@JavascriptInterface
		public void routers() {
			runOnUiThread(RouterActivity.this::finish);
		}

		/** Router Home is open and signed in: ask once whether this phone should get alerts. */
		@JavascriptInterface
		public void offerAlerts() {
			new Thread(() -> {
				String[] other = Probe.learn(RouterActivity.this, store, id);
				runOnUiThread(() -> {
					if (isDestroyed()) return;
					if (other != null) whichOne(other[0], other[1]);
					else Alerts.offer(RouterActivity.this, store, id, false, RouterActivity.this::phonesChanged);
				});
			}).start();
		}

		/** The button on Router Home's Alerts page. */
		@JavascriptInterface
		public void alertsSetup() {
			runOnUiThread(() -> Alerts.offer(RouterActivity.this, store, id, true, RouterActivity.this::phonesChanged));
		}

		/** The alert history, from the offline page. */
		@JavascriptInterface
		public void history() {
			runOnUiThread(() -> {
				startActivity(new Intent(RouterActivity.this, RoutersActivity.class).putExtra("history", true).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP));
				finish();
			});
		}

		/** Repair over SSH, from the offline page. */
		@JavascriptInterface
		public void rescue() {
			runOnUiThread(() -> startActivity(new Intent(RouterActivity.this, RescueActivity.class).putExtra("id", id)));
		}

		@JavascriptInterface
		public void ssh() {
			runOnUiThread(() -> startActivity(new Intent(RouterActivity.this, TerminalActivity.class).putExtra("id", id)));
		}
	}
}
