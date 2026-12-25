package app.routerhome;

import android.app.Activity;
import android.app.Application;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.SystemClock;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * The app lock: a fingerprint, the face or the phone's own PIN before any
 * screen shows, when the app was away for more than a minute. It covers every
 * screen from here, so none can be forgotten.
 */
public class App extends Application implements Application.ActivityLifecycleCallbacks {
	private static final String COVER = "routerhome-lock";
	private static final long AWAY = 60000;

	private static boolean unlocked, asking;
	private int visible;
	private long left;

	@Override
	public void onCreate() {
		super.onCreate();
		registerActivityLifecycleCallbacks(this);
	}

	private static SharedPreferences sp(Context c) {
		return c.getSharedPreferences("app", Context.MODE_PRIVATE);
	}

	/** On, and the phone still has a screen lock to ask for. */
	static boolean locks(Context c) {
		return sp(c).getBoolean("lock", false) && secure(c);
	}

	static boolean secure(Context c) {
		KeyguardManager k = c.getSystemService(KeyguardManager.class);
		return k != null && k.isDeviceSecure();
	}

	/** Turning it on asks once, so nobody locks themselves out. done(true) when it changed. */
	static void setLock(Activity a, boolean on, java.util.function.Consumer<Boolean> done) {
		if (!on) {
			sp(a).edit().putBoolean("lock", false).apply();
			hide(a, false);
			done.accept(true);
			return;
		}
		if (!secure(a)) { done.accept(false); return; }
		ask(a, ok -> {
			if (ok) {
				unlocked = true;
				sp(a).edit().putBoolean("lock", true).apply();
				hide(a, true);
			}
			done.accept(ok);
		});
	}

	/**
	 * No picture of the router's pages in the list of recent apps. Since Android
	 * 13 that works without forbidding your own screenshots.
	 */
	private static void hide(Activity a, boolean on) {
		if (Build.VERSION.SDK_INT >= 33) a.setRecentsScreenshotEnabled(!on);
		else if (on) a.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
		else a.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
	}

	@SuppressWarnings("deprecation")
	private static void ask(Activity a, java.util.function.Consumer<Boolean> done) {
		if (asking) return;
		asking = true;
		BiometricPrompt.Builder b = new BiometricPrompt.Builder(a).setTitle("Unlock Router Home");
		if (Build.VERSION.SDK_INT >= 30)
			b.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_WEAK | BiometricManager.Authenticators.DEVICE_CREDENTIAL);
		else b.setDeviceCredentialAllowed(true);
		try {
			b.build().authenticate(new CancellationSignal(), a.getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
				@Override
				public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult r) {
					asking = false;
					done.accept(true);
				}

				@Override
				public void onAuthenticationError(int code, CharSequence text) {
					asking = false;
					done.accept(false);
				}
			});
		} catch (RuntimeException e) {
			asking = false;
			done.accept(false);
		}
	}

	private void unlock(Activity a) {
		ask(a, ok -> {
			if (!ok) return;
			unlocked = true;
			uncover(a);
		});
	}

	/* ---------------- the cover ---------------- */

	private void cover(Activity a) {
		ViewGroup top = (ViewGroup) a.getWindow().getDecorView();
		if (top.findViewWithTag(COVER) != null) return;
		Theme.Colors c = Theme.colors(a);
		float d = a.getResources().getDisplayMetrics().density;
		LinearLayout l = new LinearLayout(a);
		l.setTag(COVER);
		l.setOrientation(LinearLayout.VERTICAL);
		l.setGravity(Gravity.CENTER);
		l.setBackgroundColor(c.bg);
		// nothing below can be touched or typed into
		l.setClickable(true);
		l.setFocusable(true);
		l.setFocusableInTouchMode(true);
		TextView t = new TextView(a);
		t.setText("Router Home is locked");
		t.setTextColor(c.ink);
		t.setTypeface(Typeface.DEFAULT_BOLD);
		t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
		l.addView(t, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
		Button b = new Button(a);
		b.setText("Unlock");
		b.setAllCaps(false);
		b.setTypeface(Typeface.DEFAULT_BOLD);
		b.setTextColor(c.accentInk);
		b.setStateListAnimator(null);
		b.setPadding((int) (28 * d), 0, (int) (28 * d), 0);
		GradientDrawable g = new GradientDrawable();
		g.setColor(c.accent);
		g.setCornerRadius(99 * d);
		b.setBackground(g);
		b.setOnClickListener(v -> unlock(a));
		LinearLayout.LayoutParams bl = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, (int) (46 * d));
		bl.topMargin = (int) (20 * d);
		l.addView(b, bl);
		top.addView(l, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
		l.requestFocus();
		android.view.inputmethod.InputMethodManager im = a.getSystemService(android.view.inputmethod.InputMethodManager.class);
		if (im != null) im.hideSoftInputFromWindow(l.getWindowToken(), 0);
	}

	private void uncover(Activity a) {
		ViewGroup top = (ViewGroup) a.getWindow().getDecorView();
		android.view.View v = top.findViewWithTag(COVER);
		if (v != null) top.removeView(v);
	}

	@Override
	public void onActivityStarted(Activity a) {
		if (visible++ == 0 && !asking && SystemClock.elapsedRealtime() - left > AWAY) unlocked = false;
		if (locks(a) && !unlocked) cover(a);
	}

	@Override
	public void onActivityResumed(Activity a) {
		if (!locks(a) || unlocked) { uncover(a); return; }
		cover(a);
		unlock(a);
	}

	@Override
	public void onActivityStopped(Activity a) {
		if (visible > 0 && --visible == 0) left = SystemClock.elapsedRealtime();
	}

	@Override
	public void onActivityCreated(Activity a, Bundle b) {
		if (locks(a)) hide(a, true);
	}

	@Override public void onActivityPaused(Activity a) { }
	@Override public void onActivitySaveInstanceState(Activity a, Bundle b) { }
	@Override public void onActivityDestroyed(Activity a) { }
}
