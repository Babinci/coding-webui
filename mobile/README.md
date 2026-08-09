# Coding WebUI Remote for Android

A small native shell for the existing responsive Coding WebUI. It deliberately does not duplicate
the React chat client or the REST/WebSocket protocol.

Native responsibilities:

- verify one HTTPS origin and one shared web login;
- encrypt the saved login with Android Keystore;
- host the same-origin WebView with strict TLS/navigation rules;
- provide Android speech recognition that stops on backgrounding, file picking, back navigation,
  credential-recovery errors, and lifecycle handling.

Build and test from the repository root:

```bash
JAVA_HOME=/path/to/jdk-17 npm run test:mobile
cd mobile
JAVA_HOME=/path/to/jdk-17 ./gradlew lintDebug assembleDebug
```

The debug APK is `app/build/outputs/apk/debug/app-debug.apk`. It is debug-signed and installable for
testing. Release signing material belongs outside Git.
