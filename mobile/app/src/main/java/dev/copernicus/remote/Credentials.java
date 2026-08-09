package dev.copernicus.remote;

import java.nio.charset.StandardCharsets;
import java.util.Base64;

public final class Credentials {
    public final String url;
    public final String username;
    public final String password;

    public Credentials(String url, String username, String password) {
        this.url = url;
        this.username = username;
        this.password = password;
    }

    public String authorizationHeader() {
        return "Basic " + Base64.getEncoder().encodeToString((username + ":" + password).getBytes(StandardCharsets.UTF_8));
    }
}
