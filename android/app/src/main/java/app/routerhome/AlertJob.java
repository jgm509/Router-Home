package app.routerhome;

import android.app.job.JobParameters;
import android.app.job.JobService;

/** Every 15 minutes: fetches waiting alerts, and notices a router that went silent. */
public class AlertJob extends JobService {
	@Override
	public boolean onStartJob(JobParameters p) {
		new Thread(() -> {
			try {
				Alerts.poll(getApplicationContext());
			} finally {
				jobFinished(p, false);
			}
		}, "alerts").start();
		return true;
	}

	@Override
	public boolean onStopJob(JobParameters p) {
		return false;	// the next one comes by itself
	}
}
