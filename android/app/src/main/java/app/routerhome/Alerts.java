package app.routerhome;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.DateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;

/**
 * Alerts from the routers, also away from home. Each router has its own channel
 * on an ntfy server and its own key; both are made here and handed over through
 * SSH. The server keeps messages for 12 hours, so nothing is lost while the
 * phone sleeps. Every half hour a router also sends a sign of life with the
 * number of devices: when that stops, the app says so, because a router without
 * internet can't.
 *
 * Kept in "alerts" preferences:
 *   ch.<router id>   {server, channel, key (encrypted), since, beat, devices, silent, seen: […]}
 *   asked.<id>       the question was answered
 *   hist             the last 200 alerts: [{id, at, title, text, page}], newest last
 *   read             when the history was last looked at
 *   live             right away (a permanent notification) or every 15 minutes
 */
final class Alerts {
	static final String SERVER = "https://ntfy.sh";
	private static final String CHANNEL = "alerts";
	/* two signs of life missed, and some time to spare */
	static final long SILENT_AFTER = 75 * 60;
	private static final Object LOCK = new Object();

	private Alerts() { }

	static SharedPreferences sp(Context c) {
		return c.getApplicationContext().getSharedPreferences("alerts", Context.MODE_PRIVATE);
	}

	static JSONObject get(Context c, String id) {
		synchronized (LOCK) {
			try {
				String v = sp(c).getString("ch." + id, null);
				return v == null ? null : new JSONObject(v);
			} catch (JSONException e) {
				return null;
			}
		}
	}

	private static void put(Context c, String id, JSONObject o) {
		synchronized (LOCK) {
			sp(c).edit().putString("ch." + id, o.toString()).commit();
		}
		StatusWidget.refresh(c);
	}

	static boolean on(Context c, String id) {
		return sp(c).contains("ch." + id);
	}

	static List<String> ids(Context c) {
		List<String> l = new ArrayList<>();
		for (String k : sp(c).getAll().keySet()) if (k.startsWith("ch.")) l.add(k.substring(3));
		return l;
	}

	static boolean live(Context c) {
		return sp(c).getBoolean("live", false);
	}

	static void setLive(Context c, boolean on) {
		sp(c).edit().putBoolean("live", on).apply();
		schedule(c);
	}

	/* ---------------- setting up ---------------- */

	/** Asks once per router; "again" when the user tapped the button. done runs on the main thread. */
	static void offer(Activity a, Routers store, String id, boolean again, Runnable done) {
		JSONObject r = store.get(id);
		if (r == null || a.isFinishing()) return;
		if (!again && (on(a, id) || sp(a).getBoolean("asked." + id, false))) return;
		String name = r.optString("name");
		new Sheet(a, "Get alerts from " + name + "?",
				"Your phone tells you when the internet was down, a new device joins or the router goes silent. Also when you're away from home.\n\n"
						+ "This phone makes a secret channel and key, and hands them to the router through SSH. Messages are encrypted and go through " + SERVER.replace("https://", "") + ".")
				.show("Turn on", false, "Not now", yes -> {
					sp(a).edit().putBoolean("asked." + id, true).apply();
					if (!yes) return;
					if (Build.VERSION.SDK_INT >= 33 && a.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
						a.requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, 3);
					new Thread(() -> {
						String problem = pair(a, store, id);
						a.runOnUiThread(() -> {
							if (a.isFinishing()) return;
							new Sheet(a, problem == null ? "Alerts are on" : "That didn't work", problem != null ? problem
									: "A test message is on its way" + (live(a) ? "." : ". Messages arrive within about 15 minutes. For messages right away, turn that on in the router list."))
									.show("OK", false, null, ok -> { });
							if (done != null) done.run();
						});
					}, "pair").start();
				});
	}

	/** Makes the channel and key and gives them to the router. Null when it worked. */
	private static String pair(Activity a, Routers store, String id) {
		String channel = Seal.newChannel(), key = Seal.newKey();
		JSONObject old = get(a, id);
		String sealed = store.lock(key);
		if (sealed == null) return "This phone's key store doesn't work, so the key can't be kept safely.";
		try (Ssh ssh = Ssh.open(a, store, id)) {
			String phone = (Build.MANUFACTURER + " " + Build.MODEL).replaceAll("[|\\r\\n\"\\\\]", " ").trim();
			Ssh.Result r = ssh.run("/usr/libexec/home-ui/phones add", phone + "|" + SERVER + "|" + channel + "|" + key + "\n", 30);
			if (r.exit == 127 || r.out.contains("not found")) return "Router Home on this router is too old for this. Update it first (More → This router → Updates).";
			if (r.exit != 0) return "The router said: " + r.out.trim();
			long now = System.currentTimeMillis() / 1000;
			put(a, id, new JSONObject().put("server", SERVER).put("channel", channel).put("key", sealed).put("since", now - 5).put("start", now));
			if (old != null) ssh.run("/usr/libexec/home-ui/phones remove " + old.optString("channel").replaceAll("[^A-Za-z0-9]", ""), null, 15);
			schedule(a);
			// the first messages: a test, and how things are
			ssh.run("( /usr/libexec/home-ui/phones test " + r.out.trim().replaceAll("[^0-9a-f]", "") + "; /usr/libexec/home-ui/phones beat now ) >/dev/null 2>&1 </dev/null &", null, 15);
			try { Thread.sleep(4000); } catch (InterruptedException ignored) { }
			poll(a);
			return null;
		} catch (Ssh.Problem p) {
			return p.getMessage();
		} catch (JSONException e) {
			return "The channel couldn't be saved.";
		}
	}

	/** Stops here at once, and tells the router when it can be reached. */
	static void off(Activity a, Routers store, String id, boolean tell) {
		JSONObject o = get(a, id);
		sp(a).edit().remove("ch." + id).apply();
		StatusWidget.refresh(a);
		schedule(a);
		if (o == null || !tell) return;
		new Thread(() -> {
			try (Ssh ssh = Ssh.open(a, store, id)) {
				ssh.run("/usr/libexec/home-ui/phones remove " + o.optString("channel").replaceAll("[^A-Za-z0-9]", ""), null, 15);
			} catch (Ssh.Problem ignored) { }
		}).start();
	}

	/* ---------------- when to look ---------------- */

	/** Every 15 minutes (the shortest Android allows), and a running service for "right away". */
	static void schedule(Context c) {
		JobScheduler js = c.getSystemService(JobScheduler.class);
		boolean any = !ids(c).isEmpty();
		if (js != null) {
			if (!any) js.cancel(1);
			else if (js.getPendingJob(1) == null)
				js.schedule(new JobInfo.Builder(1, new ComponentName(c, AlertJob.class)).setPeriodic(15 * 60 * 1000L)
						.setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true).build());
		}
		Intent i = new Intent(c, AlertService.class);
		if (any && live(c)) {
			try {
				c.startForegroundService(i);
			} catch (RuntimeException ignored) {
				// not allowed from the background right now: the job still looks every 15 minutes
			}
		} else AlertService.quit();
	}

	/* ---------------- receiving ---------------- */

	/** The phone's own internet, not the router's WiFi that the open app may be tied to. */
	static HttpURLConnection connect(Context c, String url) throws IOException {
		ConnectivityManager cm = c.getSystemService(ConnectivityManager.class);
		Network n = cm == null ? null : cm.getActiveNetwork();
		URL u = new URL(url);
		HttpURLConnection h = (HttpURLConnection) (n == null ? u.openConnection() : n.openConnection(u));
		h.setConnectTimeout(15000);
		h.setRequestProperty("User-Agent", "RouterHome");
		return h;
	}

	/** Fetches what is waiting. False when the server couldn't be reached. */
	static boolean poll(Context c) {
		boolean all = true;
		for (String id : ids(c)) {
			JSONObject o = get(c, id);
			if (o == null) continue;
			HttpURLConnection h = null;
			try {
				long asked = System.currentTimeMillis() / 1000;
				h = connect(c, o.optString("server") + "/" + o.optString("channel") + "/json?poll=1&since=" + o.optLong("since"));
				h.setReadTimeout(20000);
				if (h.getResponseCode() != 200) { all = false; continue; }
				try (BufferedReader r = new BufferedReader(new InputStreamReader(h.getInputStream(), StandardCharsets.UTF_8))) {
					String line;
					while ((line = r.readLine()) != null) receive(c, line);
				}
				// a little overlap, so nothing falls between two looks; what was seen is skipped
				change(c, id, x -> x.put("since", Math.max(x.optLong("since"), asked - 120)));
				checkSilent(c, id);
			} catch (IOException | RuntimeException e) {
				all = false;
			} finally {
				if (h != null) h.disconnect();
			}
		}
		return all;
	}

	interface Change { void apply(JSONObject o) throws JSONException; }

	/** Changes one router's entry; nothing when it was switched off meanwhile. */
	private static void change(Context c, String id, Change f) {
		synchronized (LOCK) {
			JSONObject o = get(c, id);
			if (o == null) return;
			try {
				f.apply(o);
				put(c, id, o);
			} catch (JSONException ignored) { }
		}
	}

	/** One line of the server's answer. */
	static void receive(Context c, String line) {
		try {
			if (line.trim().isEmpty()) return;
			JSONObject m = new JSONObject(line);
			if (!"message".equals(m.optString("event"))) return;
			String topic = m.optString("topic"), text = m.optString("message");
			for (String id : ids(c)) {
				JSONObject o = get(c, id);
				if (o == null || !o.optString("channel").equals(topic)) continue;
				String key = new Routers(c).unlock(o.optString("key"));
				String plain = key == null ? null : Seal.open(key, text);
				if (plain == null || seen(c, id, text)) return;
				handle(c, id, new JSONObject(plain));
				return;
			}
		} catch (JSONException ignored) {
			// not ours
		}
	}

	/** Remembers the last messages, so one is never shown twice (or replayed by someone else). */
	private static boolean seen(Context c, String id, String text) {
		String n = text.length() > 36 ? text.substring(4, 36) : text;
		boolean[] had = new boolean[1];
		change(c, id, o -> {
			JSONArray s = o.optJSONArray("seen"), next = new JSONArray();
			for (int i = 0; s != null && i < s.length(); i++) {
				if (n.equals(s.optString(i))) had[0] = true;
				if (s.length() - i < 150) next.put(s.optString(i));
			}
			if (!had[0]) next.put(n);
			o.put("seen", next);
		});
		return had[0];
	}

	private static void handle(Context c, String id, JSONObject m) {
		long at = m.optLong("at"), now = System.currentTimeMillis() / 1000;
		if (at < now - 24 * 3600) return;	// older than the server keeps anything: a copy sent again
		boolean[] back = new boolean[1];
		change(c, id, o -> {
			if (at <= o.optLong("beat")) return;
			o.put("beat", Math.min(at, now)).put("devices", m.optInt("devices")).put("up", m.optLong("up"));
			if (o.optBoolean("silent") && now - at < SILENT_AFTER) { back[0] = true; o.put("silent", false); }
		});
		JSONObject r = new Routers(c).get(id);
		String name = r == null ? "Router" : r.optString("name");
		if (back[0]) show(c, id, "silent", name, "The router is back", "It sends signs of life again.", "network/check", at);
		String t = m.optString("t");
		if ("alert".equals(t) || "test".equals(t))
			show(c, id, String.valueOf(at) + m.optString("title").hashCode(), name, m.optString("title"), m.optString("text"),
					"test".equals(t) ? "plus/alerts" : page(m.optString("page"), m.optString("title")), at);
	}

	/** Only after the server answered: then the phone is online, and the silence is the router's. */
	static void checkSilent(Context c, String id) {
		long now = System.currentTimeMillis() / 1000;
		long[] since = new long[1];
		change(c, id, o -> {
			long last = Math.max(o.optLong("beat"), o.optLong("start"));
			if (o.optBoolean("silent") || now - last < SILENT_AFTER) return;
			o.put("silent", true);
			since[0] = last;
		});
		if (since[0] == 0) return;
		JSONObject r = new Routers(c).get(id);
		show(c, id, "silent", r == null ? "Router" : r.optString("name"), "No sign of life",
				"Nothing since " + time(since[0]) + ". The internet at home or the router may be down.", "network/check", now);
	}

	static String time(long s) {
		boolean today = System.currentTimeMillis() / 1000 - s < 18 * 3600;
		return (today ? DateFormat.getTimeInstance(DateFormat.SHORT) : DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT)).format(new Date(s * 1000));
	}

	/** The page of Router Home an alert is about. Only plain page names: the text comes from outside. */
	static String page(String p, String title) {
		if (p.matches("[a-z0-9_-]+(/[a-z0-9_-]+){0,3}")) return p;
		// a router with an older Router Home doesn't say it
		return title.startsWith("New device") ? "devices" : title.startsWith("VPN") ? "network/vpn" : title.startsWith("Internet") ? "network/check"
				: title.startsWith("Firmware") ? "system/updates" : "";
	}

	/* ---------------- the history ---------------- */

	/** For the list: [{id, at, day, time, title, text, page, fresh}], newest first. */
	static JSONArray history(Context c) {
		JSONArray out = new JSONArray();
		synchronized (LOCK) {
			try {
				JSONArray h = new JSONArray(sp(c).getString("hist", "[]"));
				long read = sp(c).getLong("read", 0);
				for (int i = h.length() - 1; i >= 0; i--) {
					JSONObject o = h.getJSONObject(i);
					Date d = new Date(o.optLong("at") * 1000);
					out.put(new JSONObject(o.toString()).put("day", DateFormat.getDateInstance(DateFormat.FULL).format(d))
							.put("time", DateFormat.getTimeInstance(DateFormat.SHORT).format(d)).put("fresh", o.optLong("got") > read));
				}
			} catch (JSONException ignored) { }
		}
		return out;
	}

	static void historyRead(Context c) {
		sp(c).edit().putLong("read", System.currentTimeMillis()).apply();
	}

	/** Forgets one router's alerts, or all of them (null). */
	static void clearHistory(Context c, String id) {
		synchronized (LOCK) {
			JSONArray keep = new JSONArray();
			try {
				JSONArray h = new JSONArray(sp(c).getString("hist", "[]"));
				for (int i = 0; id != null && i < h.length(); i++) if (!id.equals(h.getJSONObject(i).optString("id"))) keep.put(h.get(i));
			} catch (JSONException ignored) { }
			sp(c).edit().putString("hist", keep.toString()).commit();
		}
	}

	private static void remember(Context c, String id, String title, String text, String page, long at) {
		synchronized (LOCK) {
			try {
				JSONArray h = new JSONArray(sp(c).getString("hist", "[]")), next = new JSONArray();
				for (int i = Math.max(0, h.length() - 199); i < h.length(); i++) next.put(h.get(i));
				next.put(new JSONObject().put("id", id).put("at", at).put("got", System.currentTimeMillis()).put("title", title).put("text", text).put("page", page));
				sp(c).edit().putString("hist", next.toString()).commit();
			} catch (JSONException ignored) { }
		}
	}

	private static void show(Context c, String id, String tag, String name, String what, String text, String page, long at) {
		remember(c, id, what, text, page, at);
		String title = name + ": " + what;
		NotificationManager nm = c.getSystemService(NotificationManager.class);
		if (nm == null) return;
		if (nm.getNotificationChannel(CHANNEL) == null)
			nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Alerts from your routers", NotificationManager.IMPORTANCE_HIGH));
		// straight to the page it is about, on the router it came from; Back leads to the list
		Intent list = new Intent(c, RoutersActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
		Intent open = new Intent(c, RouterActivity.class).putExtra("id", id).putExtra("page", page)
				.setData(android.net.Uri.parse("routerhome:" + id + "/" + page));
		nm.notify(id + ":" + tag, 10, new Notification.Builder(c, CHANNEL)
				.setSmallIcon(R.drawable.ic_stat_ssh)
				.setContentTitle(title)
				.setContentText(text)
				.setStyle(new Notification.BigTextStyle().bigText(text))
				.setWhen(at * 1000).setShowWhen(true)
				.setAutoCancel(true)
				.setContentIntent(PendingIntent.getActivities(c, 0, new Intent[] { list, open }, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
				.build());
	}
}
