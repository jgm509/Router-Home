package app.routerhome;

import android.net.http.SslCertificate;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URL;
import java.net.URLConnection;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * HTTPS to a router. Routers make their own certificate, so no authority vouches
 * for it. Like with the SSH key, the app remembers it the first time, and from
 * then on talks only to a router that has that same one. The password then never
 * travels readable over the WiFi.
 */
final class Secure {
	private Secure() { }

	/** Accepts exactly one certificate; with null: any, only to look at it (nothing secret may be sent then). */
	private static final class Pin implements X509TrustManager {
		private final String want;
		private volatile String seen;

		Pin(String fp) { want = fp; }

		@Override
		public void checkServerTrusted(X509Certificate[] chain, String type) throws CertificateException {
			if (chain == null || chain.length == 0) throw new CertificateException("no certificate");
			seen = fingerprint(chain[0]);
			if (want != null && !want.equals(seen)) throw new CertificateException("another certificate");
		}

		@Override
		public void checkClientTrusted(X509Certificate[] chain, String type) throws CertificateException {
			throw new CertificateException("not a server");
		}

		@Override
		public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
	}

	private static SSLSocketFactory factory(Pin p) throws IOException {
		try {
			SSLContext c = SSLContext.getInstance("TLS");
			c.init(null, new TrustManager[] { p }, null);
			return c.getSocketFactory();
		} catch (GeneralSecurityException e) {
			throw new IOException(e);
		}
	}

	/** SHA-256 of a certificate, "" when it can't be read. */
	static String fingerprint(X509Certificate x) {
		if (x == null) return "";
		try {
			StringBuilder s = new StringBuilder();
			for (byte b : MessageDigest.getInstance("SHA-256").digest(x.getEncoded())) s.append(String.format("%02x", b));
			return s.toString();
		} catch (GeneralSecurityException e) {
			return "";
		}
	}

	static String fingerprint(SslCertificate c) {
		return c == null ? "" : fingerprint(c.getX509Certificate());
	}

	/** The certificate of the router at this address (port 443), null when it has none or doesn't answer. */
	static String look(String host, int ms) {
		Pin p = new Pin(null);
		try (Socket plain = new Socket()) {
			plain.connect(new InetSocketAddress(host, 443), ms);
			plain.setSoTimeout(ms);
			try (SSLSocket s = (SSLSocket) factory(p).createSocket(plain, host, 443, false)) {
				s.startHandshake();
			}
			return p.seen == null || p.seen.isEmpty() ? null : p.seen;
		} catch (IOException | RuntimeException e) {
			return null;
		}
	}

	/** For an https address: only this certificate. The name in it says nothing, routers all use "OpenWrt". */
	static void pin(URLConnection c, String fp) throws IOException {
		if (!(c instanceof HttpsURLConnection)) return;
		if (fp == null || fp.isEmpty()) throw new IOException("no certificate known");
		HttpsURLConnection h = (HttpsURLConnection) c;
		h.setSSLSocketFactory(factory(new Pin(fp)));
		h.setHostnameVerifier((n, s) -> true);
	}

	/** Only for the router's public name file (id.txt), to see which router this is. */
	static void any(URLConnection c) throws IOException {
		if (!(c instanceof HttpsURLConnection)) return;
		HttpsURLConnection h = (HttpsURLConnection) c;
		h.setSSLSocketFactory(factory(new Pin(null)));
		h.setHostnameVerifier((n, s) -> true);
	}
}
