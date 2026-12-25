package app.routerhome;

import android.app.Activity;
import android.app.Dialog;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * Router Home's bottom sheet, as a native dialog: a title, some text, optional
 * content and buttons. Used wherever the app itself asks something.
 */
final class Sheet {
	interface Answer { void done(boolean yes); }

	private final Activity a;
	private final Theme.Colors c;
	private final Dialog dialog;
	private final LinearLayout body;
	private boolean answered;
	private LinearLayout list;

	Sheet(Activity a, String title, String text) {
		this.a = a;
		this.c = Theme.colors(a);
		dialog = new Dialog(a);
		dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
		body = new LinearLayout(a);
		body.setOrientation(LinearLayout.VERTICAL);
		body.setPadding(dp(16), dp(10), dp(16), dp(20));
		GradientDrawable bg = new GradientDrawable();
		bg.setColor(c.bg);
		float r = dp(24);
		bg.setCornerRadii(new float[] { r, r, r, r, 0, 0, 0, 0 });
		body.setBackground(bg);

		View grabber = new View(a);
		grabber.setBackground(round(c.line, dp(3)));
		LinearLayout.LayoutParams gl = new LinearLayout.LayoutParams(dp(40), dp(5));
		gl.gravity = Gravity.CENTER_HORIZONTAL;
		gl.bottomMargin = dp(12);
		body.addView(grabber, gl);

		TextView t = text(title, 20, c.ink);
		t.setTypeface(Typeface.DEFAULT_BOLD);
		body.addView(t, wrap(0, dp(6)));
		if (text != null) body.addView(text(text, 15, c.muted), wrap(0, dp(14)));
	}

	/* ---------------- content ---------------- */

	/** A monospace box, for key fingerprints. */
	Sheet detail(String s) {
		TextView d = text(s, 13, c.ink);
		d.setTypeface(Typeface.MONOSPACE);
		d.setTextIsSelectable(true);
		d.setPadding(dp(14), dp(12), dp(14), dp(12));
		d.setBackground(round(c.surface, dp(14)));
		body.addView(d, wrap(0, dp(4)));
		return this;
	}

	/** A text field in a group of its own. */
	EditText field(String labelText, String value, boolean lines) {
		LinearLayout group = new LinearLayout(a);
		group.setOrientation(LinearLayout.VERTICAL);
		group.setBackground(round(c.surface, dp(18)));
		group.setPadding(dp(16), dp(10), dp(16), dp(4));
		group.addView(text(labelText, 13, c.muted));
		EditText e = new EditText(a);
		e.setInputType(InputType.TYPE_CLASS_TEXT | (lines ? InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS : InputType.TYPE_TEXT_FLAG_CAP_SENTENCES));
		if (lines) {
			e.setTypeface(Typeface.MONOSPACE);
			e.setMaxLines(8);
		}
		e.setText(value);
		e.setTextColor(c.ink);
		e.setTextSize(TypedValue.COMPLEX_UNIT_SP, lines ? 14 : 16.5f);
		e.setBackground(null);
		e.setPadding(0, dp(4), 0, dp(8));
		group.addView(e, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
		body.addView(group, wrap(dp(4), dp(6)));
		return e;
	}

	/** A list to choose from: a tap closes the sheet and runs it; a second button when edit is given. */
	Sheet item(String label, String sub, Runnable tap, Runnable edit) {
		if (list == null) {
			list = new LinearLayout(a);
			list.setOrientation(LinearLayout.VERTICAL);
			android.widget.ScrollView sv = new android.widget.ScrollView(a) {
				@Override
				protected void onMeasure(int w, int h) {
					// long lists scroll inside the sheet
					super.onMeasure(w, View.MeasureSpec.makeMeasureSpec((int) (a.getResources().getDisplayMetrics().heightPixels * .45f), View.MeasureSpec.AT_MOST));
				}
			};
			sv.setBackground(round(c.surface, dp(18)));
			sv.setClipToOutline(true);
			sv.addView(list);
			body.addView(sv, wrap(dp(4), 0));
		} else {
			View line = new View(a);
			line.setBackgroundColor(c.line);
			list.addView(line, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 1));
		}
		LinearLayout row = new LinearLayout(a);
		row.setGravity(Gravity.CENTER_VERTICAL);
		row.setPadding(dp(16), dp(11), dp(8), dp(11));
		LinearLayout main = new LinearLayout(a);
		main.setOrientation(LinearLayout.VERTICAL);
		TextView t = text(label, 15.5f, c.ink);
		t.setTypeface(Typeface.DEFAULT_BOLD);
		main.addView(t);
		if (sub != null && !sub.isEmpty()) {
			TextView s = text(sub, 12.5f, c.muted);
			s.setMaxLines(2);
			s.setEllipsize(android.text.TextUtils.TruncateAt.END);
			main.addView(s);
		}
		row.addView(main, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
		row.setOnClickListener(v -> { answered = true; dialog.dismiss(); tap.run(); });
		if (edit != null) {
			TextView e = text("Edit", 14, c.accent);
			e.setTypeface(Typeface.DEFAULT_BOLD);
			e.setPadding(dp(12), dp(10), dp(12), dp(10));
			e.setOnClickListener(v -> { answered = true; dialog.dismiss(); edit.run(); });
			row.addView(e);
		}
		list.addView(row);
		return this;
	}

	/** A quiet red line under the content, such as "Delete". */
	Sheet danger(String label, Runnable tap) {
		TextView t = text(label, 15, c.bad);
		t.setTypeface(Typeface.DEFAULT_BOLD);
		t.setPadding(dp(4), dp(12), dp(4), 0);
		t.setOnClickListener(v -> { answered = true; dialog.dismiss(); tap.run(); });
		body.addView(t, wrap(0, 0));
		return this;
	}

	/** A password field and a "remember" box, in a Router Home group. */
	EditText password(CheckBox[] keep) {
		LinearLayout group = new LinearLayout(a);
		group.setOrientation(LinearLayout.VERTICAL);
		group.setBackground(round(c.surface, dp(18)));
		group.setPadding(dp(16), dp(10), dp(16), dp(4));
		TextView label = text("Password", 13, c.muted);
		group.addView(label);
		EditText pw = new EditText(a);
		pw.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
		pw.setTextColor(c.ink);
		pw.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16.5f);
		pw.setBackground(null);
		pw.setPadding(0, dp(4), 0, dp(8));
		group.addView(pw, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
		View line = new View(a);
		line.setBackgroundColor(c.line);
		group.addView(line, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 1));
		CheckBox cb = new CheckBox(a);
		cb.setText("Remember for this router");
		cb.setTextColor(c.ink);
		cb.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
		cb.setButtonTintList(ColorStateList.valueOf(c.accent));
		cb.setChecked(true);
		cb.setPadding(dp(6), dp(10), 0, dp(10));
		group.addView(cb);
		keep[0] = cb;
		body.addView(group, wrap(dp(4), 0));
		return pw;
	}

	/* ---------------- showing ---------------- */

	/** Shows it with Cancel and the given button; answer runs once. */
	void show(String yes, boolean danger, Answer answer) {
		show(yes, danger, "Cancel", answer);
	}

	/** The same with another word for "no", or without that button (null). */
	void show(String yes, boolean danger, String noLabel, Answer answer) {
		LinearLayout row = new LinearLayout(a);
		row.setOrientation(LinearLayout.HORIZONTAL);
		Button no = button(noLabel == null ? "" : noLabel, c.surface, c.ink, true);
		Button ok = button(yes, danger ? c.bad : c.accent, danger ? Color.WHITE : c.accentInk, false);
		LinearLayout.LayoutParams l1 = new LinearLayout.LayoutParams(0, dp(46), 1);
		l1.rightMargin = dp(5);
		LinearLayout.LayoutParams l2 = new LinearLayout.LayoutParams(0, dp(46), 1);
		l2.leftMargin = noLabel == null ? 0 : dp(5);
		if (noLabel != null) row.addView(no, l1);
		row.addView(ok, l2);
		body.addView(row, wrap(dp(18), 0));

		no.setOnClickListener(v -> finish(answer, false));
		ok.setOnClickListener(v -> finish(answer, true));
		dialog.setOnCancelListener(d -> finish(answer, false));

		dialog.setContentView(body);
		Window w = dialog.getWindow();
		if (w != null) {
			w.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
			w.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
			w.setGravity(Gravity.BOTTOM);
			w.setWindowAnimations(android.R.style.Animation_InputMethod);
			w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
		}
		dialog.show();
	}

	private void finish(Answer answer, boolean yes) {
		if (answered) return;
		answered = true;
		dialog.dismiss();
		answer.done(yes);
	}

	/* ---------------- pieces ---------------- */

	private Button button(String label, int bg, int fg, boolean outline) {
		Button b = new Button(a);
		b.setText(label);
		b.setAllCaps(false);
		b.setTextColor(fg);
		b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15.5f);
		b.setTypeface(Typeface.DEFAULT_BOLD);
		b.setStateListAnimator(null);
		GradientDrawable d = round(bg, dp(99));
		if (outline) d.setStroke(dp(1), c.line);
		b.setBackground(d);
		return b;
	}

	private TextView text(String s, float sp, int color) {
		TextView t = new TextView(a);
		t.setText(s);
		t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
		t.setTextColor(color);
		return t;
	}

	private static GradientDrawable round(int color, float radius) {
		GradientDrawable d = new GradientDrawable();
		d.setColor(color);
		d.setCornerRadius(radius);
		return d;
	}

	private LinearLayout.LayoutParams wrap(int top, int bottom) {
		LinearLayout.LayoutParams l = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
		l.topMargin = top;
		l.bottomMargin = bottom;
		return l;
	}

	private int dp(float v) {
		return (int) (v * a.getResources().getDisplayMetrics().density + .5f);
	}
}
