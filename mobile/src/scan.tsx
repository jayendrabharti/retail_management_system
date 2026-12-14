import { useEffect, useRef, useState } from "react";
import { CameraView, useCameraPermissions, type BarcodeScanningResult, type BarcodeType } from "expo-camera";
import { Modal, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Action, Feedback, Field, styles } from "./ui";

const formats: BarcodeType[] = ["ean13", "ean8", "upc_a", "upc_e", "code128", "code39", "itf14", "qr", "datamatrix"];

export function ScanField({ title = "Barcode or exact SKU", onCode, active, disabled }: {
  title?: string; onCode: (code: string) => void; active: boolean; disabled?: boolean;
}) {
  const [value, setValue] = useState("");
  const [camera, setCamera] = useState(false);
  const [error, setError] = useState("");
  const [permission, requestPermission] = useCameraPermissions();
  const claimed = useRef(false);
  const opening = useRef(false);
  const foreground = useRef(active);
  useEffect(() => {
    foreground.current = active && !disabled;
    if (!foreground.current) setCamera(false);
  }, [active, disabled]);

  function accept(raw: string) {
    const code = raw.trim();
    if (!code || code.length > 100 || /[\x00-\x1f\x7f]/.test(code)) {
      setError("Enter a valid barcode or SKU.");
      return;
    }
    setCamera(false);
    setError("");
    setValue("");
    onCode(code);
  }

  async function openCamera() {
    if (opening.current) return;
    opening.current = true;
    setError("");
    try {
      const result = permission?.granted ? permission : await requestPermission();
      if (!result.granted) { setError("Camera permission is unavailable. Use the code field."); return; }
      if (!foreground.current) return;
      claimed.current = false;
      setCamera(true);
    } catch {
      setError("Camera scanning is unavailable. Use the code field.");
    } finally { opening.current = false; }
  }

  function scanned(result: BarcodeScanningResult) {
    if (!camera || claimed.current || !foreground.current) return;
    claimed.current = true;
    accept(result.data);
    setCamera(false);
  }

  return <View style={styles.fields}>
    <Field label={title} value={value} onChangeText={setValue} onSubmitEditing={() => accept(value)}
      returnKeyType="search" autoCapitalize="none" autoCorrect={false} maxLength={100} editable={!disabled} />
    <View style={styles.row}>
      <Action label="Use code" disabled={disabled} onPress={() => accept(value)} />
      <Action label="Scan with camera" disabled={disabled || !active} onPress={() => void openCamera()} />
    </View>
    <Feedback text={error} error />
    <Modal visible={camera && active} animationType="slide" onRequestClose={() => setCamera(false)}>
      <SafeAreaView style={[styles.screen, styles.scroll]}>
        <Text style={styles.heading}>Scan product</Text>
        <Text style={styles.muted}>Point the rear camera at the barcode.</Text>
        {camera && active && <View style={styles.cameraFrame}>
          <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: formats }}
            onBarcodeScanned={scanned} onMountError={() => {
              setCamera(false); setError("The camera could not start. Use the code field.");
            }} />
        </View>}
        <Action label="Close camera" onPress={() => setCamera(false)} />
      </SafeAreaView>
    </Modal>
  </View>;
}

