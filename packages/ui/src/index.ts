// SPDX-License-Identifier: GPL-3.0-or-later
// Shared React components. Import design tokens separately:
//   import '@stint/ui/tokens.css'
export { Button, type ButtonProps } from './components/Button'
export { IconButton, type IconButtonProps } from './components/IconButton'
export { Menu, type MenuItem, type MenuProps } from './components/Menu'
export { Select, type SelectOption, type SelectProps } from './components/Select'
export { ColorPicker, type ColorPickerProps } from './components/ColorPicker'
export { DateInput, WeekStartContext, type DateInputProps } from './components/DateInput'
export {
  DateTimeInput,
  TimeInput,
  type DateTimeInputProps,
  type TimeInputProps,
} from './components/TimeInput'
export { Tag, type TagProps } from './components/Tag'
export { CheckBox, CheckInput, Checkbox, Field, type FieldProps } from './components/Field'
export { Card, type CardProps } from './components/Card'
export { SavedNote, useSavedFlash } from './components/SavedNote'
export { ConfirmDialog, type ConfirmDialogProps } from './components/ConfirmDialog'
export { Dialog, type DialogProps } from './components/Dialog'
export { ErrorNote } from './components/ErrorNote'
export { errorMessage } from './components/errorMessage'
export { useSubmit } from './components/useSubmit'
export { ClientForm, type ClientFormProps } from './catalog/ClientForm'
export { ProjectForm, type ProjectFormProps, type ProjectValues } from './catalog/ProjectForm'
export { ClientsView, type ClientsViewProps } from './catalog/ClientsView'
export { DeleteAction, type Deletion } from './catalog/DeleteAction'
export { TimerBar, type TimerBarProps } from './timer/TimerBar'
export { StopAtDialog, type StopAtDialogProps } from './timer/StopAtDialog'
export { useNow } from './components/useNow'
export { TotalsView, type TotalsViewProps } from './totals/TotalsView'
export { SessionLog, type SessionLogProps } from './log/SessionLog'
export {
  SessionDialog,
  type NewSessionValues,
  type OverlapCheck,
  type SessionDialogProps,
} from './log/SessionDialog'
export { SettingsView, type SettingsViewProps } from './settings/SettingsView'
export { IdleDialog, type IdleDialogProps } from './timer/IdleDialog'
export { QuickSwitcher, type QuickSwitcherProps } from './switcher/QuickSwitcher'
export { BillingView, type BillingViewProps } from './billing/BillingView'
export { BatchDialog, type BatchDialogProps, type BatchDialogActions } from './billing/BatchDialog'
export {
  CreateBatchDialog,
  type CreateBatchDialogProps,
  type NewBatchValues,
} from './billing/CreateBatchDialog'
