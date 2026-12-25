package app.routerhome;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;

/**
 * "Alerts right away": one open connection to the server. Android only lets
 * that live with a permanent notification, so it's off unless chosen; without
 * it AlertJob looks every 15 minutes. Needs no Google services.
 */
public class AlertService extends Service {
	private static volatile AlertService running;
	private volatile boolean stop;
	private volatile HttpURLConnection open;
	private volatile String listening = "";
	private Thread thread;

	static void quit() {
		AlertService s = running;
		if (s != null) s.stopSelf();
	}

	@Override
	public void onCreate() {
		super.onCreate();
		running = this;
	}

	@Override
	public int onStartCommand(Intent intent, int flags, int startId) {
		NotificationManager nm = getSystemService(NotificationManager.class);
		if (nm != null && nm.getNotificationChannel("listen") == null)
			nm.createNotificationChannel(new NotificationChannel("listen", "Waiting for alerts", NotificationManager.IMPORTANCE_MIN));
		Notification n = new Notification.Builder(this, "listen").setSmallIcon(R.drawable.ic_stat_ssh)
				.setContentTitle("Waiting for alerts").setOngoing(true)
				.setContentIntent(PendingIntent.getActivity(this, 0, new Intent(this, RoutersActivity.class), PendingIntent.FLAG_IMMUTABLE))
				.build();
		if (Build.VERSION.SDK_INT >= 34) startForeground(2, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
		else startForeground(2, n);
		if (Alerts.ids(this).isEmpty() || !Alerts.live(this)) {
			stopSelf();
			return START_NOT_STICKY;
		}
		if (thread == null) {
			thread = new Thread(this::listen, "alerts-live");
			thread.start();
		} else if (!channels().equals(listening)) {
			HttpURLConnection h = open;	// another router was added: connect again, with it
			if (h != null) new Thread(h::disconnect).start();
		}
		return START_STICKY;
	}

	private String channels() {
		StringBuilder b = new StringBuilder();
		for (String id : Alerts.ids(this)) {
			JSONObject o = Alerts.get(this, id);
			if (o != null) b.append(b.length() == 0 ? "" : ",").append(o.optString("channel"));
		}
		return b.toString();
	}

	private void listen() {
		int wait = 5;
		while (!stop) {
			// what came in meanwhile, and silent routers
			boolean ok = Alerts.poll(this);
			if (ok) {
				listening = channels();
				if (listening.isEmpty()) return;
				try {
					HttpURLConnection h = Alerts.connect(this, Alerts.SERVER + "/" + listening + "/json");
					h.setReadTimeout(150000);	// the server sends a sign of life every 45 seconds
					open = h;
					if (h.getResponseCode() == 200) {
						wait = 5;
						try (BufferedReader r = new BufferedReader(new InputStreamReader(h.getInputStream(), StandardCharsets.UTF_8))) {
							String line;
							while (!stop && (line = r.readLine()) != null) {
								Alerts.receive(this, line);
								for (String id : Alerts.ids(this)) Alerts.checkSilent(this, id);
							}
						}
					}
				} catch (Exception ignored) {
					// the network changed or the phone slept: connect again
				} finally {
					HttpURLConnection h = open;
					open = null;
					if (h != null) h.disconnect();
				}
			}
			if (stop) return;
			try {
				Thread.sleep(wait * 1000L);
			} catch (InterruptedException e) {
				return;
			}
			wait = Math.min(wait * 2, 600);
		}
	}

	@Override
	public void onDestroy() {
		stop = true;
		if (running == this) running = null;
		if (thread != null) thread.interrupt();
		HttpURLConnection h = open;
		if (h != null) new Thread(h::disconnect).start();
		super.onDestroy();
	}

	@Override
	public IBinder onBind(Intent i) {
		return null;
	}
}
