package app.routerhome;

import android.app.Activity;
import android.widget.CheckBox;
import android.widget.EditText;

import com.jcraft.jsch.ChannelExec;
import com.jcraft.jsch.JSch;
import com.jcraft.jsch.JSchException;
import com.jcraft.jsch.Session;
import com.jcraft.jsch.UIKeyboardInteractive;
import com.jcraft.jsch.UserInfo;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.ConnectException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.function.Consumer;

/**
 * Runs single commands on a router over SSH: for the repair screen, and to
 * hand over the alert key. Uses the router's saved password and SSH key, and
 * asks with the same sheets as the terminal. Never on the main thread.
 */
final class Ssh implements AutoCloseable {
	static {
		// the same choices as in TerminalActivity: Android has no Ed25519 of its own
		JSch.setConfig("ssh-ed25519", "com.jcraft.jsch.bc.SignatureEd25519");
		JSch.setConfig("ssh-ed448", "com.jcraft.jsch.bc.SignatureEd448");
		JSch.setConfig("keypairgen.eddsa", "com.jcraft.jsch.bc.KeyPairGenEdDSA");
		JSch.setConfig("xdh", "com.jcraft.jsch.bc.XDH");
	}

	static final class Result {
		int exit;
		String out;
	}

	/** Something to tell the user, in plain words. */
	static final class Problem extends Exception {
		Problem(String m) { super(m); }
	}

	private final Activity a;
	private final Session session;

	private Ssh(Activity a, Session s) {
		this.a = a;
		session = s;
	}

	/** Connects, asking for a password or about the router's key when needed. */
	static Ssh open(Activity a, Routers store, String id) throws Problem {
		JSONObject r = store.get(id);
		if (r == null) throw new Problem("This router isn't saved any more.");
		String name = r.optString("name"), host = Routers.host(r.optString("addr")), user = r.optString("user", "root");
		int port = r.optInt("sshPort", 22);
		String pw = store.password(id);
		boolean saved = pw != null, keep = false;
		for (int i = 0; i < 4; i++) {
			if (pw == null) {
				String[] p = askPassword(a, name, user, i > 0);
				if (p == null) throw new Problem("Cancelled.");
				pw = p[0];
				keep = p[1] != null;
				saved = false;
			}
			HostKeys hk = new HostKeys(store, id);
			try {
				JSch jsch = new JSch();
				jsch.setHostKeyRepository(hk);
				Session s = jsch.getSession(user, host, port);
				s.setPassword(pw);
				s.setUserInfo(new Asker(a, name, hk, pw));
				s.setConfig("StrictHostKeyChecking", "ask");
				s.setConfig("PreferredAuthentications", "password,keyboard-interactive");
				s.connect(10000);
				if (keep) store.setPassword(id, pw);
				return new Ssh(a, s);
			} catch (JSchException e) {
				String m = String.valueOf(e.getMessage());
				if (m.contains("Auth fail") || m.contains("Auth cancel") || m.contains("Too many authentication failures")) {
					if (saved) store.setPassword(id, null);
					pw = null;
					continue;
				}
				if (m.startsWith("reject HostKey") || m.startsWith("HostKey has been changed"))
					throw new Problem("The router's key wasn't accepted.");
				Throwable c = e.getCause() != null ? e.getCause() : e;
				if (c instanceof UnknownHostException) throw new Problem("Can't find " + host + ". Check the router's address.");
				if (c instanceof ConnectException)
					throw new Problem("The router doesn't accept SSH on port " + port + ". Is SSH turned on (System → Administration → SSH Access in LuCI)?");
				throw new Problem("No answer from " + host + ". Is the phone on the router's network?");
			}
		}
		throw new Problem("The password didn't work.");
	}

	/**
	 * Runs one command. stdin goes to the command without ever being part of its
	 * command line, so keys don't show up in the router's list of programs.
	 */
	Result run(String command, String stdin, int seconds) throws Problem {
		ChannelExec ch = null;
		try {
			ch = (ChannelExec) session.openChannel("exec");
			ch.setCommand(command);
			ch.setInputStream(new ByteArrayInputStream((stdin == null ? "" : stdin).getBytes(StandardCharsets.UTF_8)));
			ByteArrayOutputStream err = new ByteArrayOutputStream();
			ch.setErrStream(err);
			InputStream in = ch.getInputStream();
			ch.connect(10000);
			ByteArrayOutputStream out = new ByteArrayOutputStream();
			byte[] buf = new byte[8192];
			long end = System.nanoTime() + seconds * 1000000000L;
			while (true) {
				while (in.available() > 0) {
					int n = in.read(buf);
					if (n < 0) break;
					if (out.size() < 1 << 20) out.write(buf, 0, n);
				}
				if (ch.isClosed() && in.available() == 0) break;
				if (System.nanoTime() > end) throw new Problem("The router is taking too long to answer.");
				if (!session.isConnected()) throw new Problem("The connection to the router dropped.");
				Thread.sleep(80);
			}
			Result r = new Result();
			r.exit = ch.getExitStatus();
			r.out = new String(out.toByteArray(), StandardCharsets.UTF_8);
			if (r.out.trim().isEmpty()) r.out = new String(err.toByteArray(), StandardCharsets.UTF_8);
			return r;
		} catch (JSchException | java.io.IOException e) {
			throw new Problem("The connection to the router dropped.");
		} catch (InterruptedException e) {
			throw new Problem("Stopped.");
		} finally {
			if (ch != null) ch.disconnect();
		}
	}

	@Override
	public void close() {
		session.disconnect();
	}

	/* ---------------- questions ---------------- */

	private interface Shower { void show(Consumer<Object> answer); }

	private static Object ask(Activity a, Shower s) {
		Object[] r = new Object[1];
		CountDownLatch l = new CountDownLatch(1);
		a.runOnUiThread(() -> {
			if (a.isFinishing() || a.isDestroyed()) { l.countDown(); return; }
			s.show(v -> { r[0] = v; l.countDown(); });
		});
		try {
			// a screen that is closed meanwhile never answers
			while (!l.await(1, java.util.concurrent.TimeUnit.SECONDS)) if (a.isDestroyed()) return null;
		} catch (InterruptedException e) {
			return null;
		}
		return r[0];
	}

	private static String[] askPassword(Activity a, String name, String user, boolean again) {
		return (String[]) ask(a, answer -> {
			Sheet s = new Sheet(a, again ? "Try the password again" : "Sign in to " + name,
					"Password for " + user + ". Leave it empty if the router has no password.");
			CheckBox[] keep = new CheckBox[1];
			EditText pw = s.password(keep);
			s.show("Connect", false, yes -> answer.accept(yes
					? new String[] { pw.getText().toString(), keep[0].isChecked() ? "1" : null } : null));
			pw.requestFocus();
		});
	}

	private static final class Asker implements UserInfo, UIKeyboardInteractive {
		private final Activity a;
		private final String name, pw;
		private final HostKeys keys;

		Asker(Activity a, String name, HostKeys keys, String pw) {
			this.a = a;
			this.name = name;
			this.keys = keys;
			this.pw = pw;
		}

		@Override
		public boolean promptYesNo(String message) {
			boolean fresh = keys.found == HostKeys.NEW, changed = keys.found == HostKeys.CHANGED_KEY;
			if (!fresh && !changed) return false;
			return Boolean.TRUE.equals(ask(a, answer -> new Sheet(a, fresh ? "Trust " + name + "?" : name + "'s key changed",
					fresh ? "This is the first SSH connection to " + name + ". Router Home will remember its key, so next time it can tell it's the same router."
							: "The router answered with a different SSH key than last time. That's normal after a reflash or a reset. If you didn't do that, don't connect: another device may be answering in its place.")
					.detail(fresh ? keys.foundType + "\n" + keys.foundFp : "Saved: " + keys.savedFp + "\nNow:   " + keys.foundType + " " + keys.foundFp)
					.show(fresh ? "Trust" : "Replace key", changed, answer::accept)));
		}

		@Override
		public String[] promptKeyboardInteractive(String d, String n, String i, String[] prompt, boolean[] echo) {
			String[] r = new String[prompt.length];
			for (int k = 0; k < prompt.length; k++) {
				if (echo[k]) return null;
				r[k] = pw;
			}
			return r;
		}

		@Override public String getPassphrase() { return null; }
		@Override public String getPassword() { return pw; }
		@Override public boolean promptPassword(String m) { return pw != null; }
		@Override public boolean promptPassphrase(String m) { return false; }
		@Override public void showMessage(String m) { }
	}
}
