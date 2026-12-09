'use client'

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import {
  AlertCircle,
  Loader2,
  Lock,
  RotateCcw,
  Save,
  SlidersHorizontal,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useStepUp } from '@/components/auth/StepUpDialog'
import {
  SOCIETY_SETTINGS_FIELDS,
  groupSocietySettingFields,
  validateSocietySettingValue,
  type SocietySettingField,
  type SocietySettingKey,
  type SocietySettingValue,
} from '@/lib/domain/society-settings-fields'
import {
  getSocietySettingsAction,
  updateSocietySettingsAction,
} from '@/models/admin/society-settings-actions'

interface SocietySettingsTabProps {
  isOwner: boolean
}

type DraftMap = Partial<Record<SocietySettingKey, SocietySettingValue | string>>

export const SocietySettingsTab = ({ isOwner }: SocietySettingsTabProps) => {
  const router = useRouter()
  const { withStepUp, stepUpDialog } = useStepUp()

  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [canEdit, setCanEdit] = useState(isOwner)
  const [savedValues, setSavedValues] = useState<
    Partial<Record<SocietySettingKey, SocietySettingValue>>
  >({})
  const [draftValues, setDraftValues] = useState<DraftMap>({})
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)

  const sections = useMemo(() => groupSocietySettingFields(SOCIETY_SETTINGS_FIELDS), [])

  const loadSettings = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    const res = await getSocietySettingsAction()
    if (res.success && res.data) {
      setCanEdit(res.data.canEdit)
      setSavedValues(res.data.values)
      setDraftValues(res.data.values)
      setFieldErrors({})
    } else {
      setLoadError(res.error || 'Could not load society settings.')
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    void loadSettings()
  }, [loadSettings])

  const dirtyFields = useMemo(() => {
    return SOCIETY_SETTINGS_FIELDS.filter((field) => {
      const saved = savedValues[field.key] ?? field.defaultValue
      const draft = draftValues[field.key] ?? field.defaultValue
      if (field.type === 'number') {
        const parsed = typeof draft === 'number' ? draft : Number(String(draft).trim())
        if (String(draft).trim() === '' || !Number.isFinite(parsed)) return true
        return parsed !== saved
      }
      return draft !== saved
    })
  }, [draftValues, savedValues])

  const hasChanges = dirtyFields.length > 0

  const setFieldValue = (key: SocietySettingKey, next: SocietySettingValue | string) => {
    setDraftValues((prev) => ({ ...prev, [key]: next }))
    setFieldErrors((prev) => {
      if (!prev[key]) return prev
      const copy = { ...prev }
      delete copy[key]
      return copy
    })
  }

  const handleReset = () => {
    setDraftValues(savedValues)
    setFieldErrors({})
  }

  const handleSave = async () => {
    if (!canEdit || !hasChanges) return

    // Validate changed fields before prompting for step-up.
    const nextErrors: Record<string, string> = {}
    const payload: Array<{ key: SocietySettingKey; value: SocietySettingValue }> = []

    for (const field of dirtyFields) {
      const raw = draftValues[field.key] ?? field.defaultValue
      const check = validateSocietySettingValue(field, raw)
      if (!check.ok) {
        nextErrors[field.key] = check.error
      } else {
        payload.push({ key: field.key, value: check.value })
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors)
      toast.error(Object.values(nextErrors)[0] ?? 'Please check the highlighted settings.')
      return
    }

    setSaving(true)
    try {
      const res = await withStepUp(() => updateSocietySettingsAction(payload))
      if (res.success && res.data) {
        setSavedValues(res.data.values)
        setDraftValues(res.data.values)
        setFieldErrors({})
        const count = res.data.updatedKeys.length
        const notified = res.data.bankPolicyAffectedCount ?? 0
        const base =
          count === 1 ? 'Society setting saved.' : `${count} society settings saved.`
        toast.success(
          notified > 0
            ? `${base} Notified ${notified} affected ${notified === 1 ? 'member' : 'members'} to update their primary bank account.`
            : base,
        )
        router.refresh()
      } else if (res.code !== 'STEP_UP_REQUIRED') {
        if (res.fieldErrors) {
          const flat: Record<string, string> = {}
          for (const [k, msgs] of Object.entries(res.fieldErrors)) {
            if (msgs?.[0]) flat[k] = msgs[0]
          }
          setFieldErrors(flat)
        }
        toast.error(res.error || 'Could not save society settings.')
      }
    } catch {
      toast.error('Something went wrong while saving society settings.')
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <div className='space-y-4'>
        <Card className='bg-surface-container-lowest border border-outline-variant/15 rounded-xl p-6 flex items-center gap-2 text-xs text-muted-foreground'>
          <Loader2 className='w-4 h-4 animate-spin text-primary' />
          <span>Loading society settings…</span>
        </Card>
      </div>
    )
  }

  if (loadError) {
    return (
      <Card className='bg-error-container/10 border border-error-container/30 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-error'>
        <div className='flex items-start gap-2'>
          <AlertCircle className='w-4 h-4 shrink-0 mt-0.5' />
          <span>{loadError}</span>
        </div>
        <Button type='button' variant='outline' size='sm' onClick={() => void loadSettings()}>
          Try again
        </Button>
      </Card>
    )
  }

  return (
    <div className='space-y-5 animate-in fade-in duration-200'>
      {stepUpDialog}

      {/* Header bar */}
      <div className='flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-outline-variant/20 pb-3'>
        <div>
          <h3 className='text-sm font-bold text-primary flex items-center gap-1.5'>
            <SlidersHorizontal className='w-4 h-4 text-primary shrink-0' />
            <span>Society Settings</span>
          </h3>
          <p className='text-xs text-muted-foreground mt-0.5'>
            {canEdit
              ? 'Cooperative-wide controls. Every change requires step-up verification and is recorded in the activity log.'
              : 'Read-only view. Only the cooperative owner can change society settings.'}
          </p>
        </div>

        {canEdit ? (
          <div className='flex flex-wrap items-center gap-2'>
            {hasChanges && (
              <Button
                type='button'
                variant='outline'
                size='sm'
                disabled={saving}
                onClick={handleReset}
                className='text-xs h-9'
              >
                <RotateCcw className='w-3.5 h-3.5 mr-1' />
                Reset
              </Button>
            )}
            <Button
              type='button'
              size='sm'
              disabled={!hasChanges || saving}
              onClick={handleSave}
              className='bg-primary text-on-primary text-xs font-bold h-9 px-4'
            >
              {saving ? (
                <Loader2 className='w-3.5 h-3.5 mr-1.5 animate-spin' />
              ) : (
                <Save className='w-3.5 h-3.5 mr-1.5' />
              )}
              {saving ? 'Saving…' : 'Save changes'}
            </Button>
          </div>
        ) : (
          <div className='inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-surface-container text-muted-foreground text-[11px] font-semibold self-start sm:self-auto'>
            <Lock className='w-3.5 h-3.5 shrink-0' />
            <span>Owner only</span>
          </div>
        )}
      </div>

      {/* Grouped typed setting sections */}
      <div className='space-y-4'>
        {sections.map(({ section, fields }) => (
          <Card
            key={section.id}
            className='bg-surface-container-lowest border border-outline-variant/15 rounded-xl p-4 sm:p-5 shadow-sm space-y-4'
          >
            <div className='border-b border-outline-variant/15 pb-3'>
              <h4 className='text-xs font-bold uppercase tracking-wider text-primary'>
                {section.title}
              </h4>
              <p className='text-xs text-muted-foreground mt-0.5'>
                {section.description}
              </p>
            </div>

            <div className='divide-y divide-outline-variant/15'>
              {fields.map((field) => (
                <SettingFieldRow
                  key={field.key}
                  field={field}
                  value={draftValues[field.key] ?? field.defaultValue}
                  disabled={!canEdit || saving}
                  error={fieldErrors[field.key]}
                  onChange={(next) => setFieldValue(field.key, next)}
                />
              ))}
            </div>
          </Card>
        ))}
      </div>
    </div>
  )
}

function SettingFieldRow({
  field,
  value,
  disabled,
  error,
  onChange,
}: {
  field: SocietySettingField
  value: SocietySettingValue | string
  disabled: boolean
  error?: string
  onChange: (next: SocietySettingValue | string) => void
}) {
  const inputId = `society-setting-${field.key}`

  if (field.type === 'boolean') {
    const checked = Boolean(value)
    const statusText = checked
      ? (field.enabledLabel ?? 'Enabled')
      : (field.disabledLabel ?? 'Disabled')

    return (
      <div className='py-4 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-start justify-between gap-3'>
        <div className='space-y-1 min-w-0'>
          <div className='flex flex-wrap items-center gap-2'>
            <Label htmlFor={inputId} className='text-sm font-semibold text-primary'>
              {field.label}
            </Label>
            <span
              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                checked
                  ? 'bg-success-container text-on-success'
                  : 'bg-surface-container-high text-muted-foreground'
              }`}
            >
              {statusText}
            </span>
          </div>
          <p className='text-xs text-muted-foreground leading-relaxed'>
            {field.description}
          </p>
          {field.note && (
            <p className='text-[11px] text-muted-foreground'>{field.note}</p>
          )}
          {error && (
            <p role='alert' className='text-xs text-error'>
              {error}
            </p>
          )}
        </div>

        <button
          id={inputId}
          type='button'
          role='switch'
          aria-checked={checked}
          aria-label={field.label}
          disabled={disabled}
          onClick={() => onChange(!checked)}
          className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border border-outline-variant/40 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 self-start ${
            checked ? 'bg-primary border-primary' : 'bg-muted-foreground/30'
          } ${disabled ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'}`}
        >
          <span
            aria-hidden='true'
            className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${
              checked ? 'translate-x-6' : 'translate-x-0.5'
            }`}
          />
        </button>
      </div>
    )
  }

  if (field.type === 'number') {
    return (
      <div className='py-4 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-start justify-between gap-3'>
        <div className='space-y-1 min-w-0'>
          <Label htmlFor={inputId} className='text-sm font-semibold text-primary'>
            {field.label}
          </Label>
          <p className='text-xs text-muted-foreground leading-relaxed'>
            {field.description}
          </p>
          {field.note && (
            <p className='text-[11px] text-muted-foreground'>{field.note}</p>
          )}
          {error && (
            <p role='alert' className='text-xs text-error'>
              {error}
            </p>
          )}
        </div>

        <div className='flex items-center gap-2 shrink-0'>
          <Input
            id={inputId}
            type='number'
            inputMode={field.integer ? 'numeric' : 'decimal'}
            min={field.min}
            max={field.max}
            step={field.step ?? (field.integer ? 1 : 'any')}
            disabled={disabled}
            value={String(value)}
            onChange={(e) => onChange(e.target.value)}
            className='w-28 text-base sm:text-sm'
          />
          {field.unit && (
            <span className='text-xs text-muted-foreground whitespace-nowrap'>
              {field.unit}
            </span>
          )}
        </div>
      </div>
    )
  }

  // field.type === 'select'
  const current = String(value)
  return (
    <div className='py-4 first:pt-0 last:pb-0 space-y-2.5'>
      <div className='space-y-1'>
        <Label htmlFor={inputId} className='text-sm font-semibold text-primary'>
          {field.label}
        </Label>
        <p className='text-xs text-muted-foreground leading-relaxed'>
          {field.description}
        </p>
        {field.note && (
          <p className='text-[11px] text-muted-foreground'>{field.note}</p>
        )}
      </div>

      <div
        id={inputId}
        role='radiogroup'
        aria-label={field.label}
        className='grid grid-cols-1 sm:grid-cols-3 gap-2'
      >
        {field.options.map((opt) => {
          const selected = current === opt.value
          return (
            <button
              key={opt.value}
              type='button'
              role='radio'
              aria-checked={selected}
              disabled={disabled}
              onClick={() => onChange(opt.value)}
              className={`text-left rounded-lg border p-3 transition-colors ${
                selected
                  ? 'border-primary bg-primary/5 text-primary'
                  : 'border-outline-variant/30 bg-background text-foreground hover:border-primary/40'
              } ${disabled ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'}`}
            >
              <div className='text-xs font-bold'>{opt.label}</div>
              {opt.description && (
                <div className='text-[11px] text-muted-foreground mt-0.5'>
                  {opt.description}
                </div>
              )}
            </button>
          )
        })}
      </div>

      {error && (
        <p role='alert' className='text-xs text-error'>
          {error}
        </p>
      )}
    </div>
  )
}

export default SocietySettingsTab
