import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import {
  AdaptiveModalSheet,
  SheetHeaderSubtitle,
  type SheetHeader,
} from "@/components/adaptive-modal-sheet";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { localizeRoomError } from "./errors";

export function RoomEditSheet({
  visible,
  roomId,
  roomName,
  description,
  hostLabel,
  saving,
  offline,
  onClose,
  onSave,
}: {
  visible: boolean;
  roomId: string;
  roomName: string;
  description: string;
  hostLabel: string;
  saving?: boolean;
  offline?: boolean;
  onClose: () => void;
  onSave: (input: { name: string; description: string }) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(roomName);
  const [editedDescription, setEditedDescription] = useState(description);
  const [nameError, setNameError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  const [wasVisible, setWasVisible] = useState(visible);
  const [loadedRoomId, setLoadedRoomId] = useState(roomId);

  if (visible !== wasVisible || (visible && roomId !== loadedRoomId)) {
    setWasVisible(visible);
    setLoadedRoomId(roomId);
    if (visible) {
      setName(roomName);
      setEditedDescription(description);
      setNameError(null);
      setSubmitError(null);
      setSubmitting(false);
      setResetKey((current) => current + 1);
    }
  }

  const handleClose = useCallback(() => onClose(), [onClose]);
  const handleNameChange = useCallback((value: string) => {
    setName(value);
    setNameError(null);
  }, []);
  const handleDescriptionChange = useCallback((value: string) => {
    setEditedDescription(value);
  }, []);
  const clearSubmitError = useCallback(() => setSubmitError(null), []);

  const handleSave = useCallback(async () => {
    if (offline || saving || submitting) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setNameError(t("rooms.nameRequired"));
      return;
    }
    setSubmitError(null);
    setSubmitting(true);
    try {
      await onSave({ name: trimmedName, description: editedDescription.trim() });
    } catch (error) {
      setSubmitError(localizeRoomError(error, t));
    } finally {
      setSubmitting(false);
    }
  }, [editedDescription, name, offline, onSave, saving, submitting, t]);
  const handleSavePress = useCallback(() => {
    void handleSave();
  }, [handleSave]);

  const header = useMemo<SheetHeader>(
    () => ({
      title: t("rooms.editTitle"),
      subtitle: <SheetHeaderSubtitle text={t("rooms.editSubtitle", { host: hostLabel })} />,
    }),
    [hostLabel, t],
  );
  const busy = Boolean(saving || submitting);
  const footer = useMemo(
    () => (
      <View style={styles.footer}>
        <Button variant="secondary" onPress={handleClose} testID="rooms-edit-cancel">
          {t("rooms.cancel")}
        </Button>
        <Button
          variant="default"
          disabled={busy || offline}
          loading={busy}
          accessibilityHint={offline ? t("rooms.offlineBody") : undefined}
          onPress={handleSavePress}
          testID="rooms-edit-save"
        >
          {busy ? t("rooms.savingChanges") : t("rooms.saveChanges")}
        </Button>
      </View>
    ),
    [busy, handleClose, handleSavePress, offline, t],
  );

  return (
    <AdaptiveModalSheet
      visible={visible}
      onClose={handleClose}
      header={header}
      footer={footer}
      testID="rooms-edit-sheet"
    >
      {offline ? (
        <Alert
          variant="warning"
          size="sm"
          title={t("rooms.offlineTitle")}
          description={t("rooms.offlineBody")}
          testID="rooms-edit-offline"
        />
      ) : null}
      {submitError ? (
        <Alert variant="error" size="sm" description={submitError} testID="rooms-edit-error">
          <Button variant="ghost" size="sm" onPress={clearSubmitError}>
            {t("rooms.dismiss")}
          </Button>
        </Alert>
      ) : null}
      <Field label={t("rooms.nameLabel")} error={nameError}>
        <FormTextInput
          initialValue={name}
          resetKey={resetKey}
          onChangeText={handleNameChange}
          placeholder={t("rooms.namePlaceholder")}
          testID="rooms-edit-name"
        />
      </Field>
      <Field label={t("rooms.descriptionLabel")}>
        <FormTextInput
          initialValue={editedDescription}
          resetKey={resetKey}
          onChangeText={handleDescriptionChange}
          placeholder={t("rooms.descriptionPlaceholder")}
          multiline
          numberOfLines={4}
          textAlignVertical="top"
          style={styles.descriptionInput}
          testID="rooms-edit-description"
        />
      </Field>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  footer: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
  descriptionInput: {
    minHeight: 96,
  },
}));
