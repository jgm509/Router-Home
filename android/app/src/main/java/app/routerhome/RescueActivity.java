package app.routerhome;

import android.app.Activity;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONObject;

/**
 * Repair over SSH, for when Router Home's page doesn't open (assets/rescue.html).
 * The page can only ask for the actions below, never run a command of its own.
 */
public class RescueActivity extends Activity {
	private WebView web;
	private Routers store;
	private String id;
	private Ssh ssh;
	private HomeNet net;
	private final java.util.concurrent.ExecutorService io = java.util.concurrent.Executors.newSingleThreadExecutor();

	@Override
	protected void onCreate(Bundle state) {
		super.onCreate(state);
		store = new Routers(this);
		id = getIntent().getStringExtra("id");
		JSONObject r = id == null ? null : store.get(id);
		if (r == null) { finish(); return; }
		setTitle("Repair " + r.optString("name"));
		net = new HomeNet(this, r.optString("addr"));	// stay on the router's WiFi, also when it has no internet
		web = Web.make(this);
		web.addJavascriptInterface(new Api(), "RR");
		web.loadUrl("file:///android_asset/rescue.html#" + android.net.Uri.encode(r.optString("name")));
	}

	@Override
	protected void onDestroy() {
		if (net != null) net.close();
		io.execute(() -> { if (ssh != null) ssh.close(); });
		io.shutdown();
		if (web != null) {
			if (web.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) web.getParent()).removeView(web);
			web.destroy();
		}
		super.onDestroy();
	}

	private static final String H = "/usr/libexec/home-ui/";

	/** The network may restart under this connection: the router finishes the command by itself. */
	private static String later(String cmd) {
		return "L=/tmp/home-ui-rescue; rm -f $L.end; ( ( " + cmd + " ) >$L.log 2>&1 </dev/null; echo $? >$L.end ) >/dev/null 2>&1 </dev/null & "
				+ "while [ ! -f /tmp/home-ui-rescue.end ]; do sleep 1; done; cat /tmp/home-ui-rescue.log; exit $(cat /tmp/home-ui-rescue.end)";
	}

	/** The command for an action, or null. */
	static String command(String action, String arg) {
		switch (action) {
		case "check": return H + "diagnose";
		// only the fixes the check itself offers, by their id
		case "fix": return arg != null && arg.matches("[A-Za-z0-9_.:-]{1,80}") ? later(H + "diag-fix " + arg) : null;
		case "dns": return "/etc/init.d/dnsmasq enable; /etc/init.d/dnsmasq restart; sleep 3; pidof dnsmasq >/dev/null && echo running || { logread | grep dnsmasq | tail -n 4; exit 1; }";
		case "page": return "/etc/init.d/rpcd restart; /etc/init.d/uhttpd enable; /etc/init.d/uhttpd restart; sleep 2; pidof uhttpd >/dev/null && echo running || { logread | grep uhttpd | tail -n 4; exit 1; }";
		case "points": return H + "goodconf list";
		case "goback": return later(H + "goodconf restore && echo done");
		case "undo": return later(H + "goodconf undo && echo done");
		case "reboot": return "( sleep 1; reboot ) >/dev/null 2>&1 </dev/null & echo ok";
		default: return null;
		}
	}

	private final class Api {
		/** Runs an action; the answer goes to window.result(action, exit, text). exit -1: no connection. */
		@JavascriptInterface
		public void run(String action, String arg) {
			String cmd = command(action, arg);
			if (cmd == null) return;
			io.execute(() -> {
				int exit = -1;
				String out;
				try {
					if (ssh == null) ssh = Ssh.open(RescueActivity.this, store, id);
					Ssh.Result r = ssh.run(cmd, null, action.equals("check") || action.equals("fix") ? 150 : 60);
					exit = r.exit;
					out = r.out;
				} catch (Ssh.Problem p) {
					out = p.getMessage();
					if (ssh != null) ssh.close();
					ssh = null;	// the next tap connects again
				}
				final int e = exit;
				final String o = out;
				runOnUiThread(() -> {
					if (!isDestroyed()) web.evaluateJavascript("window.result&&result(" + Web.js(action) + "," + e + "," + Web.js(o) + ")", null);
				});
			});
		}

		@JavascriptInterface
		public void ssh() {
			runOnUiThread(() -> startActivity(new android.content.Intent(RescueActivity.this, TerminalActivity.class).putExtra("id", id)));
		}

		@JavascriptInterface
		public void open() {
			runOnUiThread(() -> {
				startActivity(new android.content.Intent(RescueActivity.this, RouterActivity.class).putExtra("id", id));
				finish();
			});
		}

		@JavascriptInterface
		public void close() {
			runOnUiThread(RescueActivity.this::finish);
		}
	}
}
