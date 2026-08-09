package dev.copernicus.remote;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

public final class CredentialPayload {
    private static final int MAX_FIELD_BYTES = 16 * 1024;

    private CredentialPayload() {}

    public static byte[] encode(Credentials credentials) {
        try {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            DataOutputStream output = new DataOutputStream(bytes);
            write(output, credentials.url);
            write(output, credentials.username);
            write(output, credentials.password);
            return bytes.toByteArray();
        } catch (IOException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    public static Credentials decode(byte[] payload) {
        try {
            DataInputStream input = new DataInputStream(new ByteArrayInputStream(payload));
            Credentials credentials = new Credentials(read(input), read(input), read(input));
            if (input.read() != -1) throw new IllegalArgumentException("Unexpected credential data");
            return credentials;
        } catch (IOException error) {
            throw new IllegalArgumentException("Invalid credential data", error);
        }
    }

    private static void write(DataOutputStream output, String value) throws IOException {
        byte[] bytes = value.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > MAX_FIELD_BYTES) throw new IllegalArgumentException("Credential field is too long");
        output.writeInt(bytes.length);
        output.write(bytes);
    }

    private static String read(DataInputStream input) throws IOException {
        int length = input.readInt();
        if (length < 0 || length > MAX_FIELD_BYTES) throw new IllegalArgumentException("Invalid credential field length");
        byte[] bytes = new byte[length];
        input.readFully(bytes);
        return new String(bytes, StandardCharsets.UTF_8);
    }
}
