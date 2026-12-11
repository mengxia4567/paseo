import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import {
  StyleSheet,
  View,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Portal } from "@gorhom/portal";
import { useAnimatedReaction, useAnimatedRef } from "react-native-reanimated";
import { StyleSheet as ThemedStyleSheet } from "react-native-unistyles";
import { scheduleOnRN } from "react-native-worklets";
import {
  Autocomplete,
  type AutocompleteOption,
  type AutocompleteStatus,
} from "@/components/ui/autocomplete";
import {
  measureFloatingPanelPortalHost,
  useFloatingPanelPortalHostName,
} from "@/components/ui/floating-panel-portal";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { KeyboardTranslateView, useKeyboardAnchor, useKeyboardShift } from "@/keyboard/shift";
import type { Theme } from "@/styles/theme";
import { paintHexOver } from "@/utils/color";
import { PopoverFrame } from "./internal/frame";
import type { AnchorAtRest } from "./internal/placement";

interface AutocompletePopoverProps {
  visible: boolean;
  children: ReactNode;
  anchorStyle?: StyleProp<ViewStyle>;
  options: readonly AutocompleteOption[];
  selectedIndex: number;
  onSelect: (option: AutocompleteOption) => void;
  status?: AutocompleteStatus | null;
  toolbar?: ReactNode;
  unifiedSurface?: boolean;
}

export function AutocompletePopover({
  visible,
  children,
  anchorStyle,
  options,
  selectedIndex,
  onSelect,
  status,
  toolbar,
  unifiedSurface = false,
}: AutocompletePopoverProps): ReactElement | null {
  "use no memo";
  // React Compiler memoizes effect captures by reading SharedValue.value during render.
  const anchorRef = useAnimatedRef<View>();
  // The animated ref returns its native handle, which React 19 would call as a ref cleanup.
  // The anchor stays a plain View: its style is the caller's Unistyles style.
  const setAnchorElement = useCallback(
    (element: View | null) => {
      anchorRef(element);
    },
    [anchorRef],
  );
  const [anchorAtRest, setAnchorAtRest] = useState<AnchorAtRest | null>(null);
  const windowDimensions = useWindowDimensions();
  const portalHostName = useFloatingPanelPortalHostName();
  const { isMoving } = useKeyboardShift();
  const anchor = useKeyboardAnchor();
  const { measureAtRest } = anchor;
  const measurementGeneration = useRef(0);
  // A retained panel stays mounted while hidden; its anchor cannot be measured until it shows.
  const isPanelActive = useRetainedPanelActive();
  const canMeasure = isPanelActive && visible && (options.length === 0 || selectedIndex >= 0);

  const remeasure = useCallback(() => {
    if (!canMeasure) return;
    const anchorElement = anchorRef.current;
    if (!anchorElement) return;
    const generation = measurementGeneration.current;
    void Promise.all([
      measureAtRest(anchorElement),
      measureFloatingPanelPortalHost(portalHostName),
    ]).then(([anchorRect, hostRect]) => {
      if (generation !== measurementGeneration.current || !anchorRect || !hostRect) {
        return undefined;
      }
      setAnchorAtRest({
        x: anchorRect.x - hostRect.x,
        y: anchorRect.y - hostRect.y,
        width: anchorRect.width,
        height: anchorRect.height,
        hostHeight: hostRect.height,
      });
      return undefined;
    });
  }, [anchorRef, canMeasure, measureAtRest, portalHostName]);

  useEffect(() => {
    measurementGeneration.current += 1;
    if (!canMeasure) {
      setAnchorAtRest(null);
      return;
    }

    remeasure();
    const raf = requestAnimationFrame(remeasure);

    return () => {
      measurementGeneration.current += 1;
      cancelAnimationFrame(raf);
    };
  }, [canMeasure, remeasure, windowDimensions.width, windowDimensions.height]);

  useAnimatedReaction(
    () => isMoving.value,
    (moving, wasMoving) => {
      if (wasMoving && !moving) {
        scheduleOnRN(remeasure);
      }
    },
    [isMoving, remeasure],
  );

  const results = (
    <Autocomplete
      options={options}
      selectedIndex={selectedIndex}
      onSelect={onSelect}
      status={status}
      embedded={unifiedSurface}
    />
  );

  // The layer covers the host and rides the anchor's keyboard translation; the frame inside it
  // places the popover. A layer that spans the host keeps the popover inside its parent's bounds,
  // which Android hit-testing requires.
  return (
    <View ref={setAnchorElement} onLayout={remeasure} style={anchorStyle} collapsable={false}>
      {children}
      {canMeasure && anchorAtRest ? (
        <Portal hostName={portalHostName}>
          <KeyboardTranslateView
            {...anchor.translation}
            style={StyleSheet.absoluteFill}
            pointerEvents="box-none"
          >
            <PopoverFrame
              anchorRef={anchorRef}
              anchorAtRest={anchorAtRest}
              reservedLift={anchor.reservedLift}
            >
              {unifiedSurface ? (
                <View style={styles.surface} testID="composer-autocomplete-surface">
                  {toolbar ? <View style={styles.header}>{toolbar}</View> : null}
                  {results}
                </View>
              ) : (
                <>
                  {toolbar}
                  {results}
                </>
              )}
            </PopoverFrame>
          </KeyboardTranslateView>
        </Portal>
      ) : null}
    </View>
  );
}

const styles = ThemedStyleSheet.create((theme: Theme) => ({
  surface: {
    flexShrink: 1,
    backgroundColor: paintHexOver(theme.colors.surface0, theme.colors.surface1),
    borderColor: theme.colors.borderAccent,
    borderWidth: theme.borderWidth[1],
    borderRadius: Math.min(theme.borderRadius.lg, 8),
    overflow: "hidden",
    ...theme.shadow.md,
  },
  header: {
    paddingTop: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    borderBottomColor: theme.colors.border,
    borderBottomWidth: theme.borderWidth[1],
  },
}));
