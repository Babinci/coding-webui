package dev.copernicus.remote;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.ByteBuffer;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public final class CredentialStore {
    private static final String KEY_ALIAS = "coding-webui-login";
    private static final String PREFERENCES = "dev.copernicus.remote.login";
    private static final String ENCRYPTED = "encrypted";
    private static final byte VERSION = 1;
    private final SharedPreferences preferences;

    public CredentialStore(Context context) {
        preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
    }

    public void save(Credentials credentials) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey());
        byte[] encrypted = cipher.doFinal(CredentialPayload.encode(credentials));
        byte[] iv = cipher.getIV();
        ByteBuffer payload = ByteBuffer.allocate(2 + iv.length + encrypted.length)
                .put(VERSION).put((byte) iv.length).put(iv).put(encrypted);
        preferences.edit().putString(ENCRYPTED, Base64.encodeToString(payload.array(), Base64.NO_WRAP)).apply();
    }

    public Credentials load() {
        String value = preferences.getString(ENCRYPTED, null);
        if (value == null) return null;
        try {
            ByteBuffer payload = ByteBuffer.wrap(Base64.decode(value, Base64.NO_WRAP));
            if (payload.get() != VERSION) throw new IllegalArgumentException("Unsupported login format");
            int ivLength = Byte.toUnsignedInt(payload.get());
            if (ivLength < 12 || ivLength > 32 || payload.remaining() <= ivLength) throw new IllegalArgumentException("Invalid login data");
            byte[] iv = new byte[ivLength];
            byte[] encrypted = new byte[payload.remaining() - ivLength];
            payload.get(iv).get(encrypted);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, getKey(), new GCMParameterSpec(128, iv));
            return CredentialPayload.decode(cipher.doFinal(encrypted));
        } catch (Exception invalidOrReplacedKey) {
            clear();
            return null;
        }
    }

    public void clear() {
        preferences.edit().remove(ENCRYPTED).apply();
    }

    private SecretKey getOrCreateKey() throws Exception {
        SecretKey key = getKey();
        if (key != null) return key;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return generator.generateKey();
    }

    private SecretKey getKey() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        return (SecretKey) store.getKey(KEY_ALIAS, null);
    }
}
