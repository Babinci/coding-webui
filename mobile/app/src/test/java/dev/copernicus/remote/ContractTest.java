package dev.copernicus.remote;

public final class ContractTest {
    public static void main(String[] args) {
        assert ConnectionSettings.normalize(" https://Code.Example.test ").equals("https://code.example.test/");
        assert ConnectionSettings.normalize("https://code.example.test:8443/").equals("https://code.example.test:8443/");
        rejects("http://code.example.test");
        rejects("https://owner@code.example.test");
        rejects("https://code.example.test/subpath");
        rejects("https://code.example.test/?secret=yes");
        rejects("javascript:alert(1)");
        assert ConnectionSettings.sameOrigin("https://code.example.test/", "https://code.example.test/#/s/123");
        assert !ConnectionSettings.sameOrigin("https://code.example.test/", "https://evil.example.test/");

        Credentials credentials = new Credentials("https://code.example.test/", "owner", "pąssword:with:colons");
        assert credentials.authorizationHeader().equals("Basic b3duZXI6cMSFc3N3b3JkOndpdGg6Y29sb25z");
        Credentials restored = CredentialPayload.decode(CredentialPayload.encode(credentials));
        assert restored.url.equals(credentials.url);
        assert restored.username.equals(credentials.username);
        assert restored.password.equals(credentials.password);

        String script = NativeVoiceEvent.script("done", "quote ' slash \\ line\nseparator\u2028");
        assert script.equals("window.dispatchEvent(new CustomEvent('coding-webui:native-dictation',{detail:{type:\"done\",text:\"quote ' slash \\\\ line\\nseparator\\u2028\"}}));") : script;

        System.out.println("mobile contract tests: ok");
    }

    private static void rejects(String value) {
        try {
            ConnectionSettings.normalize(value);
            throw new AssertionError("accepted unsafe URL: " + value);
        } catch (IllegalArgumentException expected) {
            // expected
        }
    }
}
