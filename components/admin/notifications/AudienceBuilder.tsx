'use client'

import { useState, useTransition } from 'react'
import { Search, Users, X } from 'lucide-react'
import { NotificationAudienceType } from '@/generated/prisma/enums'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { AUDIENCE_OPTIONS, type AudienceSpec } from '@/features/notification/campaigns/rules'
import type { AudienceRecipient } from '@/features/notification/campaigns/audience'
import { searchMembersForNotificationAction } from '@/models/notifications/campaigns'

const SELECT = 'h-9 w-full rounded-md border border-input bg-background px-2 text-sm'

export interface AudienceBuilderProps {
  value: AudienceSpec
  onChange: (next: AudienceSpec) => void
  selectedMembers: AudienceRecipient[]
  onSelectedMembersChange: (next: AudienceRecipient[]) => void
  eajoGroups: Array<{ id: string; title: string; activeParticipantCount: number }>
  disabled?: boolean
}

/**
 * Controlled audience filter builder (P4-05).
 * Presents only server-defined filters (never arbitrary SQL/JSON) and ensures staff accounts
 * cannot be selected.
 */
export function AudienceBuilder({
  value,
  onChange,
  selectedMembers,
  onSelectedMembersChange,
  eajoGroups,
  disabled,
}: AudienceBuilderProps) {
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<AudienceRecipient[]>([])
  const [hasSearched, setHasSearched] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [searching, startSearch] = useTransition()

  const selectedIds = new Set(selectedMembers.map((m) => m.id))

  const handleSelectType = (type: NotificationAudienceType) => {
    if (type === NotificationAudienceType.SPECIFIC_MEMBERS) {
      onChange({ type, memberIds: selectedMembers.map((m) => m.id) })
    } else if (type === NotificationAudienceType.ACTIVE_EAJO_PARTICIPANTS) {
      onChange({ type, eajoGroupId: null })
    } else {
      onChange({ type })
    }
  }

  const runSearch = () => {
    setSearchError(null)
    startSearch(async () => {
      const res = await searchMembersForNotificationAction({ query: searchQuery })
      if (!res.success) {
        setSearchError(res.error ?? 'Failed to search members.')
        return
      }
      setSearchResults(res.data)
      setHasSearched(true)
    })
  }

  const addMember = (member: AudienceRecipient) => {
    if (selectedIds.has(member.id)) return
    const next = [...selectedMembers, member]
    onSelectedMembersChange(next)
    onChange({
      type: NotificationAudienceType.SPECIFIC_MEMBERS,
      memberIds: next.map((m) => m.id),
    })
  }

  const removeMember = (id: string) => {
    const next = selectedMembers.filter((m) => m.id !== id)
    onSelectedMembersChange(next)
    onChange({
      type: NotificationAudienceType.SPECIFIC_MEMBERS,
      memberIds: next.map((m) => m.id),
    })
  }

  return (
    <div className='space-y-4'>
      <div className='space-y-2'>
        <Label className='text-sm font-medium flex items-center gap-1.5'>
          <Users className='w-4 h-4' /> Target audience
        </Label>
        <div className='grid grid-cols-1 md:grid-cols-2 gap-2'>
          {AUDIENCE_OPTIONS.map((opt) => {
            const active = value.type === opt.type
            return (
              <button
                key={opt.type}
                type='button'
                disabled={disabled}
                onClick={() => handleSelectType(opt.type)}
                className={`text-left rounded-lg border p-3 transition-colors ${
                  active
                    ? 'border-primary bg-primary/5 ring-1 ring-primary'
                    : 'border-border hover:bg-muted/40'
                }`}
              >
                <div className='flex items-center justify-between gap-2'>
                  <span className='text-sm font-medium'>{opt.label}</span>
                  {opt.alwaysRequiresConfirmation && (
                    <span className='rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300'>
                      Confirmation required
                    </span>
                  )}
                </div>
                <p className='text-xs text-muted-foreground mt-1'>{opt.description}</p>
              </button>
            )
          })}
        </div>
      </div>

      {value.type === NotificationAudienceType.SPECIFIC_MEMBERS && (
        <div className='rounded-lg border p-3 space-y-3 bg-muted/20'>
          <div className='space-y-1.5'>
            <Label htmlFor='member-picker-search' className='text-xs font-medium'>
              Find active members by name or membership number
            </Label>
            <div className='flex gap-2'>
              <Input
                id='member-picker-search'
                placeholder='e.g. Adaeze or CK-0001'
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    runSearch()
                  }
                }}
                disabled={disabled || searching}
              />
              <Button
                type='button'
                variant='outline'
                onClick={runSearch}
                disabled={disabled || searching}
              >
                <Search className='w-4 h-4 mr-1' /> {searching ? 'Searching…' : 'Search'}
              </Button>
            </div>
            {searchError && <p className='text-xs text-destructive'>{searchError}</p>}
          </div>

          {hasSearched && (
            <div className='space-y-1.5'>
              <div className='text-xs text-muted-foreground'>
                {searchResults.length === 0
                  ? 'No active members matched your search.'
                  : `Showing ${searchResults.length} active member${searchResults.length === 1 ? '' : 's'}:`}
              </div>
              {searchResults.length > 0 && (
                <div className='max-h-44 overflow-y-auto divide-y rounded border bg-background'>
                  {searchResults.map((m) => {
                    const chosen = selectedIds.has(m.id)
                    return (
                      <div key={m.id} className='flex items-center justify-between px-3 py-2 text-xs'>
                        <div>
                          <span className='font-medium'>{m.name}</span>
                          {m.memberNumber && (
                            <span className='ml-2 text-muted-foreground'>({m.memberNumber})</span>
                          )}
                        </div>
                        <Button
                          type='button'
                          size='sm'
                          variant={chosen ? 'secondary' : 'outline'}
                          disabled={disabled || chosen}
                          onClick={() => addMember(m)}
                        >
                          {chosen ? 'Selected' : 'Add'}
                        </Button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          <div className='space-y-1.5'>
            <div className='text-xs font-medium'>
              Selected members ({selectedMembers.length})
            </div>
            {selectedMembers.length === 0 ? (
              <p className='text-xs text-muted-foreground'>
                No members selected yet. Search above to add one or more active members.
              </p>
            ) : (
              <div className='flex flex-wrap gap-1.5'>
                {selectedMembers.map((m) => (
                  <span
                    key={m.id}
                    className='inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary'
                  >
                    {m.name}
                    {m.memberNumber ? ` (${m.memberNumber})` : ''}
                    <button
                      type='button'
                      aria-label={`Remove ${m.name}`}
                      disabled={disabled}
                      onClick={() => removeMember(m.id)}
                      className='ml-0.5 rounded-full hover:bg-primary/20 p-0.5'
                    >
                      <X className='w-3 h-3' />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {value.type === NotificationAudienceType.ACTIVE_EAJO_PARTICIPANTS && (
        <div className='rounded-lg border p-3 space-y-1.5 bg-muted/20'>
          <Label htmlFor='eajo-group-filter' className='text-xs font-medium'>
            E-ajo group scope
          </Label>
          <select
            id='eajo-group-filter'
            className={SELECT}
            disabled={disabled}
            value={value.eajoGroupId ?? ''}
            onChange={(e) =>
              onChange({
                type: NotificationAudienceType.ACTIVE_EAJO_PARTICIPANTS,
                eajoGroupId: e.target.value || null,
              })
            }
          >
            <option value=''>All active e-ajo groups</option>
            {eajoGroups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.title} ({g.activeParticipantCount} active participant
                {g.activeParticipantCount === 1 ? '' : 's'})
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  )
}
