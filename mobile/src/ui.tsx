import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from "react-native";

export const colors = { page: "#101418", card: "#1a2026", border: "#3a454f", text: "#f5f7fa",
  muted: "#b5c0c9", accent: "#a7f3d0", ink: "#0c2119", error: "#fda4af" };

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.page },
  scroll: { gap: 14, padding: 16, paddingBottom: 24 },
  header: { gap: 4, paddingHorizontal: 16, paddingVertical: 13, borderBottomWidth: 1, borderColor: colors.border },
  heading: { color: colors.text, fontSize: 24, fontWeight: "700" },
  title: { color: colors.text, fontSize: 18, fontWeight: "600" },
  body: { color: colors.text, fontSize: 16, lineHeight: 22 },
  muted: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  error: { color: colors.error, fontSize: 15, lineHeight: 21 },
  panel: { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1, borderRadius: 14, padding: 14, gap: 10 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  fields: { gap: 6 },
  input: { minHeight: 48, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8,
    borderWidth: 1, borderColor: colors.border, color: colors.text, backgroundColor: colors.page, fontSize: 16 },
  button: { minHeight: 48, borderRadius: 9, paddingHorizontal: 13, paddingVertical: 9,
    borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center" },
  buttonText: { color: colors.text, fontSize: 15, textAlign: "center", fontWeight: "600" },
  primary: { backgroundColor: colors.accent, borderColor: colors.accent },
  primaryText: { color: colors.ink },
  disabled: { opacity: 0.48 },
  tabs: { flexDirection: "row", gap: 4, padding: 7, borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  tab: { flex: 1, minWidth: 0, paddingHorizontal: 2 },
  cameraFrame: { height: 310, overflow: "hidden", borderRadius: 12, backgroundColor: "#000" },
});

export function Panel({ title, children }: { title?: string; children: ReactNode }) {
  return <View style={styles.panel}>
    {title && <Text accessibilityRole="header" style={styles.title}>{title}</Text>}
    {children}
  </View>;
}

export function Action({ label, onPress, disabled, primary, tab }: {
  label: string; onPress: () => void; disabled?: boolean; primary?: boolean; tab?: boolean;
}) {
  return <Pressable accessibilityRole={tab ? "tab" : "button"} accessibilityState={{ disabled, selected: tab ? !!primary : undefined }}
    disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.button, primary && styles.primary, tab && styles.tab, (disabled || pressed) && styles.disabled]}>
    <Text style={[styles.buttonText, primary && styles.primaryText]}>{label}</Text>
  </Pressable>;
}

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  return <View style={styles.fields}>
    <Text style={styles.muted}>{label}</Text>
    <TextInput accessibilityLabel={label} placeholderTextColor={colors.muted} style={styles.input} {...props} />
  </View>;
}

export function Feedback({ text, error = false }: { text?: string; error?: boolean }) {
  return text ? <Text accessibilityRole={error ? "alert" : undefined} accessibilityLiveRegion="polite"
    style={error ? styles.error : styles.muted}>{text}</Text> : null;
}

export function Loading({ label = "Loading…" }: { label?: string }) {
  return <View style={styles.row}><ActivityIndicator color={colors.accent} /><Text style={styles.muted}>{label}</Text></View>;
}

