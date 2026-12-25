package app.routerhome;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.Map;

/**
 * The home screen widget: up to four routers with a dot, the number of devices
 * and when it was heard from. At home it asks the router; away it uses the
 * signs of life that come with the alerts.
 */
public class StatusWidget extends AppWidgetProvider {
	private static final String LOOK = "app.routerhome.LOOK";
	/* what the last look found; gone with the app, then the alerts tell */
	private static final Map<String, String> FOUND = new HashMap<>();
	private static long lookedAt;

	@Override
	public void onUpdate(Context c, AppWidgetManager m, int[] ids) {
		draw(c);
		look(c);
	}

	@Override
	public void onReceive(Context c, Intent i) {
		if (LOOK.equals(i.getAction())) look(c);
		else super.onReceive(c, i);
	}

	private void look(Context c) {
		PendingResult done = goAsync();
		new Thread(() -> {
			try {
				Routers store = new Routers(c);
				JSONArray a = store.all();
				Thread[] t = new Thread[Math.min(4, a.length())];
				for (int i = 0; i < t.length; i++) {
					String id = a.optJSONObject(i).optString("id");
					t[i] = new Thread(() -> {
						String s = Probe.state(c, store, id);
						synchronized (FOUND) { FOUND.put(id, s); }
					});
					t[i].start();
				}
				// a broadcast has about 10 seconds
				for (Thread x : t) x.join(7000);
				synchronized (FOUND) { lookedAt = System.currentTimeMillis(); }
				draw(c);
			} catch (InterruptedException | RuntimeException ignored) {
			} finally {
				done.finish();
			}
		}).start();
	}

	/** Draws every widget again with what is known now. */
	static void refresh(Context c) {
		try {
			draw(c);
		} catch (RuntimeException ignored) { }
	}

	private static void draw(Context c) {
		AppWidgetManager m = AppWidgetManager.getInstance(c);
		if (m == null) return;
		int[] ids = m.getAppWidgetIds(new ComponentName(c, StatusWidget.class));
		if (ids == null || ids.length == 0) return;
		Theme.Colors t = Theme.colors(c);
		RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.widget);
		v.setInt(R.id.widget_bg, "setColorFilter", t.surface);
		v.setInt(R.id.widget_refresh, "setColorFilter", t.muted);
		v.setTextColor(R.id.widget_title, t.muted);
		v.setOnClickPendingIntent(R.id.widget_refresh, PendingIntent.getBroadcast(c, 0, new Intent(c, StatusWidget.class).setAction(LOOK), PendingIntent.FLAG_IMMUTABLE));
		v.removeAllViews(R.id.widget_list);
		JSONArray a = new Routers(c).all();
		for (int i = 0; i < Math.min(4, a.length()); i++) {
			JSONObject r = a.optJSONObject(i);
			String id = r.optString("id");
			RemoteViews w = new RemoteViews(c.getPackageName(), R.layout.widget_row);
			String[] s = say(c, id);
			w.setInt(R.id.row_dot, "setColorFilter", "good".equals(s[0]) ? t.good : "bad".equals(s[0]) ? t.bad : "warn".equals(s[0]) ? t.warn : t.muted);
			w.setTextViewText(R.id.row_name, r.optString("name"));
			w.setTextColor(R.id.row_name, t.ink);
			w.setTextViewText(R.id.row_sub, s[1]);
			w.setTextColor(R.id.row_sub, t.muted);
			w.setInt(R.id.row_ssh, "setColorFilter", t.accent);
			w.setOnClickPendingIntent(R.id.row_main, open(c, RouterActivity.class, id));
			w.setOnClickPendingIntent(R.id.row_ssh, open(c, TerminalActivity.class, id));
			v.addView(R.id.widget_list, w);
		}
		if (a.length() == 0) {
			v.setOnClickPendingIntent(R.id.widget_list, PendingIntent.getActivity(c, 0, new Intent(c, RoutersActivity.class), PendingIntent.FLAG_IMMUTABLE));
			v.setTextViewText(R.id.widget_title, "Tap to add a router");
		}
		m.updateAppWidget(ids, v);
	}

	private static PendingIntent open(Context c, Class<?> k, String id) {
		// the address makes each button its own; without it Android would reuse the first one's router
		Intent i = new Intent(c, k).putExtra("id", id).setData(Uri.parse("routerhome:" + id))
				.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
		return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
	}

	/** {good|bad|warn|"", text} for the widget and the list. */
	static String[] say(Context c, String id) {
		String f;
		long at;
		synchronized (FOUND) {
			f = FOUND.get(id);
			at = lookedAt;
		}
		if (System.currentTimeMillis() - at > 45 * 60000L) f = null;
		JSONObject o = Alerts.get(c, id);
		long beat = o == null ? 0 : o.optLong("beat"), now = System.currentTimeMillis() / 1000;
		String dev = beat == 0 ? "" : o.optInt("devices") + (o.optInt("devices") == 1 ? " device" : " devices");
		if ("on".equals(f)) return new String[] { "good", beat > 0 && now - beat < Alerts.SILENT_AFTER ? "Answers · " + dev : "Answers" };
		if ("web".equals(f)) return new String[] { "warn", "On, but its page doesn't answer" };
		if (o != null && o.optBoolean("silent")) return new String[] { "bad", "Silent since " + Alerts.time(Math.max(beat, o.optLong("start"))) };
		if (beat > 0 && now - beat < Alerts.SILENT_AFTER) return new String[] { "good", "Online at " + Alerts.time(beat) + " · " + dev };
		if (f == null) return new String[] { "", "" };
		return new String[] { "", "Not reachable from here" };
	}
}
