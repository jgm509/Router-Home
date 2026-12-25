package app.routerhome;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * The secret channel between a router and this phone, and its encryption: the
 * other half of usr/libexec/home-ui/phones. "rh1:" nonce(16) tag(32) text, in
 * hex; HMAC-SHA256 in counter mode, then HMAC-SHA256 over nonce and text.
 */
final class Seal {
	private static final SecureRandom RND = new SecureRandom();
	private static final String LETTERS = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

	private Seal() { }

	/** 32 letters and digits: about 190 random bits, so two phones never pick the same one. */
	static String newChannel() {
		StringBuilder b = new StringBuilder("rh");
		for (int i = 0; i < 32; i++) b.append(LETTERS.charAt(RND.nextInt(LETTERS.length())));
		return b.toString();
	}

	/** 256 random bits, in hex. */
	static String newKey() {
		byte[] k = new byte[32];
		RND.nextBytes(k);
		StringBuilder b = new StringBuilder();
		for (byte x : k) b.append(String.format(java.util.Locale.ROOT, "%02x", x));
		return b.toString();
	}

	static byte[] unhex(String s) {
		if (s.length() % 2 != 0) return null;
		byte[] r = new byte[s.length() / 2];
		for (int i = 0; i < r.length; i++) {
			int h = Character.digit(s.charAt(2 * i), 16), l = Character.digit(s.charAt(2 * i + 1), 16);
			if (h < 0 || l < 0) return null;
			r[i] = (byte) (h << 4 | l);
		}
		return r;
	}

	private static byte[] hmac(byte[] key, byte[]... parts) throws GeneralSecurityException {
		Mac m = Mac.getInstance("HmacSHA256");
		m.init(new SecretKeySpec(key, "HmacSHA256"));
		for (byte[] p : parts) m.update(p);
		return m.doFinal();
	}

	/** The text, or null when the message isn't from this router (or was changed on the way). */
	static String open(String keyHex, String message) {
		try {
			if (message == null || !message.startsWith("rh1:")) return null;
			byte[] k = unhex(keyHex), b = unhex(message.substring(4).trim());
			if (k == null || k.length != 32 || b == null || b.length < 49) return null;
			byte[] nonce = Arrays.copyOf(b, 16), tag = Arrays.copyOfRange(b, 16, 48), ct = Arrays.copyOfRange(b, 48, b.length);
			byte[] enc = hmac(k, "enc".getBytes(StandardCharsets.US_ASCII)), mac = hmac(k, "mac".getBytes(StandardCharsets.US_ASCII));
			if (!MessageDigest.isEqual(tag, hmac(mac, nonce, ct))) return null;
			for (int i = 0; i * 32 < ct.length; i++) {
				byte[] s = hmac(enc, nonce, ByteBuffer.allocate(4).putInt(i).array());
				for (int j = 0; j < 32 && i * 32 + j < ct.length; j++) ct[i * 32 + j] ^= s[j];
			}
			return new String(ct, StandardCharsets.UTF_8);
		} catch (GeneralSecurityException e) {
			return null;
		}
	}
}
