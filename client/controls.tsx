import type { PluginTheme } from '@getpaseo/plugin';
import { Pressable, Text } from 'react-native';
import { Icon } from '@getpaseo/plugin/client/react-native';

export function IconAction({ label, icon, onPress, disabled = false, theme }: {
  label: string; icon: string; onPress: () => void; disabled?: boolean; theme: PluginTheme;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint={label}
    accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center',
      borderRadius: 8, opacity: disabled ? 0.4 : pressed ? 0.65 : 1 })}>
    <Icon name={icon} size={18} color={theme.colors.foregroundMuted} />
  </Pressable>;
}

export function Action({ label, onPress, disabled = false, primary = false, danger = false, quiet = false, theme }: {
  label: string; onPress: () => void; disabled?: boolean; primary?: boolean; danger?: boolean; quiet?: boolean; theme: PluginTheme;
}) {
  const c = theme.colors;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
    disabled={disabled} onPress={onPress} style={({ pressed }) => ({ minHeight: 44, minWidth: 44,
      justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 11, borderRadius: 9,
      borderWidth: 1, borderColor: primary ? c.accent : c.border,
      backgroundColor: primary ? c.accent : quiet ? c.surface0 : c.surface2, opacity: disabled ? 0.45 : pressed ? 0.75 : 1,
      flexShrink: 1 })}>
    <Text style={{ color: primary ? c.accentForeground : danger ? c.statusDanger : c.foreground,
      fontSize: 14, fontWeight: '600', textAlign: 'center' }}>{label}</Text>
  </Pressable>;
}
