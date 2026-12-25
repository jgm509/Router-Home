package app.routerhome;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** After the phone restarts or the app is updated: listen for alerts again. */
public class BootReceiver extends BroadcastReceiver {
	@Override
	public void onReceive(Context c, Intent i) {
		String a = i == null ? null : i.getAction();
		if (Intent.ACTION_BOOT_COMPLETED.equals(a) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)) Alerts.schedule(c);
	}
}
