package dev.copernicus.remote;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;

public final class ConnectionSettings {
    private ConnectionSettings() {}

    public static String normalize(String value) {
        try {
            URI uri = new URI(value.trim());
            String path = uri.getPath();
            if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null
                    || uri.getUserInfo() != null || uri.getQuery() != null || uri.getFragment() != null
                    || (path != null && !path.isEmpty() && !"/".equals(path))) {
                throw new IllegalArgumentException("Use the HTTPS origin, for example https://code.example.com");
            }
            return new URI("https", null, uri.getHost().toLowerCase(Locale.ROOT), uri.getPort(), "/", null, null).toASCIIString();
        } catch (URISyntaxException | NullPointerException error) {
            throw new IllegalArgumentException("Use a valid HTTPS server URL", error);
        }
    }

    public static boolean sameOrigin(String configuredUrl, String candidateUrl) {
        try {
            URI configured = new URI(normalize(configuredUrl));
            URI candidate = new URI(candidateUrl);
            return "https".equalsIgnoreCase(candidate.getScheme())
                    && configured.getHost().equalsIgnoreCase(candidate.getHost())
                    && effectivePort(configured) == effectivePort(candidate);
        } catch (IllegalArgumentException | URISyntaxException | NullPointerException error) {
            return false;
        }
    }

    private static int effectivePort(URI uri) {
        return uri.getPort() == -1 ? 443 : uri.getPort();
    }
}
