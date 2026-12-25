package app.routerhome;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

/**
 * The first screen: the list of routers (assets/routers.html). Only this page
 * gets the "RH" bridge, which can change the saved routers; router pages run
 * in RouterActivity's own web view and never see it.
 */
public class RoutersActivity extends Activity {
	private WebView web;
	private Routers store;
	private boolean loaded;

	@Override
	protected void onCreate(Bundle state) {
		super.onCreate(state);
		store = new Routers(this);
		web = Web.make(this);
		web.addJavascriptInterface(new Api(), "RH");
		web.setWebViewClient(new WebViewClient() {
			@Override
			public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
				Uri u = req.getUrl();
				if ("file".equals(u.getScheme())) return false;
				Web.openExternal(RoutersActivity.this, u);
				return true;
			}

			@Override
			public void onPageFinished(WebView v, String url) {
				loaded = true;
				if (getIntent().getBooleanExtra("history", false)) web.evaluateJavascript("showHistory()", null);
			}
		});
		web.loadUrl("file:///android_asset/routers.html");
		Alerts.schedule(this);
	}

	@Override
	protected void onNewIntent(Intent i) {
		super.onNewIntent(i);
		setIntent(i);
		if (loaded && i.getBooleanExtra("history", false)) web.evaluateJavascript("showHistory()", null);
	}

	@Override
	protected void onResume() {
		super.onResume();
		// back from a router or a terminal: a password, a key or the theme may have changed
		if (!loaded) return;
		Web.retheme(this, web);
		web.evaluateJavascript("window.refresh && refresh()", null);
	}

	@Override
	public void onBackPressed() {
		web.evaluateJavascript("window.back ? back() : false", v -> {
			if (!"true".equals(v)) finish();
		});
	}

	/** Calls a function of the page with texts. */
	private void tell(String fn, String... args) {
		StringBuilder b = new StringBuilder("window." + fn + "&&" + fn + "(");
		for (int i = 0; i < args.length; i++) b.append(i > 0 ? "," : "").append(Web.js(args[i]));
		runOnUiThread(() -> { if (!isDestroyed()) web.evaluateJavascript(b.append(")").toString(), null); });
	}

	private void start(Class<?> c, String id) {
		if (store.get(id) == null) return;
		runOnUiThread(() -> startActivity(new Intent(this, c).putExtra("id", id)));
	}

	/** window.RH in routers.html */
	private final class Api {
		@JavascriptInterface
		public String list() {
			return store.forPage().toString();
		}

		/** Returns the router's id, or "" if it couldn't be saved. */
		@JavascriptInterface
		public String save(String json) {
			try {
				return store.save(new JSONObject(json));
			} catch (Exception e) {
				return "";
			}
		}

		@JavascriptInterface
		public void remove(String id) {
			store.remove(id);
			Alerts.clearHistory(RoutersActivity.this, id);
			runOnUiThread(() -> Alerts.off(RoutersActivity.this, store, id, false));
		}

		/** Looks which routers answer; each result goes to window.dot(id, state). */
		@JavascriptInterface
		public void look() {
			org.json.JSONArray a = store.all();
			for (int i = 0; i < a.length(); i++) {
				String id = a.optJSONObject(i).optString("id");
				new Thread(() -> {
					String s = Probe.state(getApplicationContext(), store, id);
					tell("dot", id, s);
				}).start();
			}
		}

		/** What the alerts know of each router: {id: {on, silent, last, devices}}, and the app's own settings. */
		@JavascriptInterface
		public String extras() {
			try {
				JSONObject o = new JSONObject(), r = new JSONObject();
				for (String id : Alerts.ids(RoutersActivity.this)) {
					JSONObject x = Alerts.get(RoutersActivity.this, id);
					if (x == null) continue;
					long beat = x.optLong("beat");
					r.put(id, new JSONObject().put("silent", x.optBoolean("silent")).put("devices", x.optInt("devices"))
							.put("last", beat > 0 ? Alerts.time(beat) : "")
							.put("fresh", beat > 0 && System.currentTimeMillis() / 1000 - beat < Alerts.SILENT_AFTER));
				}
				return o.put("alerts", r).put("live", Alerts.live(RoutersActivity.this)).put("lock", App.locks(RoutersActivity.this))
						.put("canLock", App.secure(RoutersActivity.this)).toString();
			} catch (org.json.JSONException e) {
				return "{}";
			}
		}

		@JavascriptInterface
		public void lock(boolean on) {
			runOnUiThread(() -> App.setLock(RoutersActivity.this, on, ok -> web.evaluateJavascript("refreshExtras()", null)));
		}

		@JavascriptInterface
		public void live(boolean on) {
			Alerts.setLive(getApplicationContext(), on);
		}

		@JavascriptInterface
		public void alerts(String id, boolean on) {
			runOnUiThread(() -> {
				if (on) Alerts.offer(RoutersActivity.this, store, id, true, () -> web.evaluateJavascript("refreshExtras()", null));
				else Alerts.off(RoutersActivity.this, store, id, true);
			});
		}

		@JavascriptInterface
		public String history() {
			return Alerts.history(RoutersActivity.this).toString();
		}

		@JavascriptInterface
		public void historyRead() {
			Alerts.historyRead(RoutersActivity.this);
		}

		@JavascriptInterface
		public void clearHistory() {
			Alerts.clearHistory(RoutersActivity.this, null);
		}

		/** A router at one of its pages, from the alert history. */
		@JavascriptInterface
		public void openPage(String id, String page) {
			if (store.get(id) == null) return;
			runOnUiThread(() -> startActivity(new Intent(RoutersActivity.this, RouterActivity.class).putExtra("id", id).putExtra("page", Alerts.page(page, ""))));
		}

		/** Fetches waiting alerts now, then shows them in the list. */
		@JavascriptInterface
		public void fetch() {
			new Thread(() -> {
				Alerts.poll(getApplicationContext());
				tell("refreshExtras");
			}).start();
		}

		@JavascriptInterface
		public void rescue(String id) {
			start(RescueActivity.class, id);
		}

		/** Is it the phone, the WiFi or the line? Steps go to window.testStep, the numbers to window.testDone. */
		@JavascriptInterface
		public void test(String id) {
			new Thread(() -> {
				JSONObject o = Probe.phone(getApplicationContext(), store, id, s -> tell("testStep", s));
				tell("testDone", o.toString());
			}).start();
		}

		@JavascriptInterface
		public void forgetKey(String id) {
			store.clearHostKey(id);
		}

		@JavascriptInterface
		public void open(String id) {
			start(RouterActivity.class, id);
		}

		@JavascriptInterface
		public void ssh(String id) {
			start(TerminalActivity.class, id);
		}
	}
}
