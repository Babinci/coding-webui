package dev.copernicus.remote;

public final class NativeVoiceEvent {
    private NativeVoiceEvent() {}

    public static String script(String type, String text) {
        return "window.dispatchEvent(new CustomEvent('coding-webui:native-dictation',{detail:{type:"
                + quote(type) + ",text:" + quote(text) + "}}));";
    }

    private static String quote(String value) {
        StringBuilder out = new StringBuilder(value.length() + 2).append('"');
        for (int index = 0; index < value.length(); index++) {
            char character = value.charAt(index);
            switch (character) {
                case '"': out.append("\\\""); break;
                case '\\': out.append("\\\\"); break;
                case '\b': out.append("\\b"); break;
                case '\f': out.append("\\f"); break;
                case '\n': out.append("\\n"); break;
                case '\r': out.append("\\r"); break;
                case '\t': out.append("\\t"); break;
                default:
                    if (character < 0x20 || character == '\u2028' || character == '\u2029') out.append(String.format("\\u%04x", (int) character));
                    else out.append(character);
            }
        }
        return out.append('"').toString();
    }
}
