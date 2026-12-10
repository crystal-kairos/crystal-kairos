'use client'

import React, { useState } from 'react'
import {
  UserPlus,
  Edit2,
  ShieldCheck,
  Clock,
  HeartPulse,
  Lock,
} from 'lucide-react'
import { Button } from '../ui/button'
import { Card } from '../ui/card'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '../ui/dialog'
import { HorizontalScrollStrip } from '../ui/HorizontalScrollStrip'
import { ScrollableTable } from '../ui/ScrollableTable'
import { createAdminStaffAction } from '@/models/admin/actions'
import { toast } from 'sonner'
import { useRouter } from 'next/navigation'
import { AdminPermission } from '@/generated/prisma/enums'
import { AdminPermissionsEditor } from './AdminPermissionsEditor'
import { SocietyBankAccountsManager } from './SocietyBankAccountsManager'
import { SocietySettingsTab } from './SocietySettingsTab'
import Link from 'next/link'

interface StaffMember {
  id: string
  name: string
  email: string
  role: string
  lastLoginAt: Date | null
  createdAt: Date
  permissions?: AdminPermission[]
  isActive?: boolean
}

interface AdminSettingsClientProps {
  staff: StaffMember[]
  actorRole?: string
  /** UF-05: show the Society tab only to staff who may read society settings. */
  canViewSociety?: boolean
}

export const AdminSettingsClient = ({
  staff: initialStaff,
  actorRole = 'ADMIN',
  canViewSociety = false,
}: AdminSettingsClientProps) => {
  const router = useRouter()
  const isOwner = actorRole === 'OWNER'
  const [activeTab, setActiveTab] = useState<
    'users' | 'permissions' | 'society-accounts' | 'society'
  >('users')

  // Staff States
  const [staff, setStaff] = useState<StaffMember[]>(initialStaff)
  const [selectedStaffId, setSelectedStaffId] = useState<string | null>(
    initialStaff.find((s) => s.role === 'ADMIN')?.id ??
      initialStaff[0]?.id ??
      null,
  )
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false)
  const [newStaffName, setNewStaffName] = useState('')
  const [newStaffEmail, setNewStaffEmail] = useState('')
  const [newStaffPassword, setNewStaffPassword] = useState('')
  const [loading, setLoading] = useState(false)

  const selectedStaff =
    staff.find((s) => s.id === selectedStaffId) ?? staff[0] ?? null

  const handleAddStaffSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newStaffName || !newStaffEmail) {
      toast.error('Please enter name and email.')
      return
    }

    setLoading(true)
    try {
      const result = await createAdminStaffAction({
        name: newStaffName,
        email: newStaffEmail,
        role: 'ADMIN',
        password: newStaffPassword || undefined,
      })

      if (result.success && result.data) {
        toast.success('Staff member created successfully!')
        setNewStaffName('')
        setNewStaffEmail('')
        setNewStaffPassword('')
        setIsAddDialogOpen(false)
        router.refresh()
      } else {
        toast.error(result.error || 'Failed to create staff member.')
      }
    } catch (err) {
      console.error(err)
      toast.error('Something went wrong.')
    } finally {
      setLoading(false)
    }
  }


  return (
    <div className='flex flex-col gap-6 w-full py-2'>
      {/* Page Header */}
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div>
          <h2 className='text-2xl font-bold font-heading text-primary leading-tight'>
            System Settings
          </h2>
          <p className='text-muted-foreground text-xs mt-1'>
            Manage staff, their permissions, receiving accounts and society
            settings.
          </p>
        </div>

        <div className='flex flex-wrap items-center gap-4'>
          {isOwner && (
            // P4-04: owner-only health view of the scheduled jobs
            <Link
              href='/admin/settings/jobs'
              className='text-xs font-bold text-primary underline flex items-center gap-1'
            >
              <Clock className='w-4 h-4' />
              <span>Scheduled jobs</span>
            </Link>
          )}
          {isOwner && (
            // P5-05: owner-only operations health
            <Link
              href='/admin/settings/health'
              className='text-xs font-bold text-primary underline flex items-center gap-1'
            >
              <HeartPulse className='w-4 h-4' />
              <span>System health</span>
            </Link>
          )}
          <Link
            href='/admin/settings/permissions'
            className='text-xs font-bold text-primary underline flex items-center gap-1'
          >
            <ShieldCheck className='w-4 h-4' />
            <span>Full permissions matrix</span>
          </Link>
        </div>
      </div>

      {/* Tab Navigation (UF-14: scrolls active tab into view on narrow screens) */}
      <HorizontalScrollStrip
        activeKey={activeTab}
        role='tablist'
        aria-label='Settings sections'
        className='border-b border-outline-variant/30 mb-2'
        contentClassName='gap-5 pb-0'
      >
        <button
          type='button'
          role='tab'
          aria-selected={activeTab === 'users'}
          onClick={() => setActiveTab('users')}
          className={`shrink-0 pb-2 text-xs font-bold uppercase tracking-wider transition-colors border-b-2 ${
            activeTab === 'users'
              ? 'text-primary border-primary'
              : 'text-muted-foreground border-transparent hover:text-primary'
          }`}
        >
          Staff
        </button>
        <button
          type='button'
          role='tab'
          aria-selected={activeTab === 'permissions'}
          onClick={() => setActiveTab('permissions')}
          className={`shrink-0 pb-2 text-xs font-bold uppercase tracking-wider transition-colors border-b-2 ${
            activeTab === 'permissions'
              ? 'text-primary border-primary'
              : 'text-muted-foreground border-transparent hover:text-primary'
          }`}
        >
          Staff permissions
        </button>
        <button
          type='button'
          role='tab'
          aria-selected={activeTab === 'society-accounts'}
          onClick={() => setActiveTab('society-accounts')}
          className={`shrink-0 pb-2 text-xs font-bold uppercase tracking-wider transition-colors border-b-2 ${
            activeTab === 'society-accounts'
              ? 'text-primary border-primary'
              : 'text-muted-foreground border-transparent hover:text-primary'
          }`}
        >
          Receiving accounts
        </button>
        {canViewSociety && (
          <button
            type='button'
            role='tab'
            aria-selected={activeTab === 'society'}
            onClick={() => setActiveTab('society')}
            className={`shrink-0 pb-2 text-xs font-bold uppercase tracking-wider transition-colors border-b-2 ${
              activeTab === 'society'
                ? 'text-primary border-primary'
                : 'text-muted-foreground border-transparent hover:text-primary'
            }`}
          >
            Society
          </button>
        )}
      </HorizontalScrollStrip>

      {/* Tab Content: Staff */}
      {activeTab === 'users' && (
        <div className='space-y-4 animate-in fade-in duration-200'>
          {/* Action Bar */}
          <div className='flex flex-wrap justify-between items-center gap-2'>
            <h3 className='font-bold text-sm text-primary uppercase tracking-wide'>
              Admin Staff Directory
            </h3>

            {isOwner && (
              <Dialog open={isAddDialogOpen} onOpenChange={setIsAddDialogOpen}>
                <DialogTrigger asChild>
                  <Button className='bg-primary text-on-primary text-xs font-bold uppercase tracking-wider px-4 py-2 h-9 rounded-sm flex items-center gap-1.5 cursor-pointer shadow-sm'>
                    <UserPlus className='w-4 h-4' />
                    <span>Add staff</span>
                  </Button>
                </DialogTrigger>
                <DialogContent mobileSheet className='sm:max-w-106.25'>
                  <form
                    onSubmit={handleAddStaffSubmit}
                    autoComplete='off'
                    className='flex min-h-0 flex-1 flex-col'
                  >
                    <DialogHeader>
                      <DialogTitle className='text-primary font-heading font-bold text-base'>
                        Add staff member
                      </DialogTitle>
                      <DialogDescription className='text-xs text-muted-foreground'>
                        Create an administrative staff account. Leave the
                        password blank to send a single-use 24-hour setup link.
                      </DialogDescription>
                    </DialogHeader>

                    <DialogBody>
                      <div className='grid gap-4'>
                        <div className='grid grid-cols-1 sm:grid-cols-4 sm:items-center gap-1.5 sm:gap-4'>
                          <Label
                            htmlFor='name'
                            className='sm:text-right text-xs font-semibold text-primary'
                          >
                            Name
                          </Label>
                          <Input
                            id='name'
                            name='new-staff-name'
                            autoComplete='off'
                            value={newStaffName}
                            onChange={(e) => setNewStaffName(e.target.value)}
                            placeholder='e.g. Aisha E.'
                            className='sm:col-span-3'
                            required
                          />
                        </div>
                        <div className='grid grid-cols-1 sm:grid-cols-4 sm:items-center gap-1.5 sm:gap-4'>
                          <Label
                            htmlFor='email'
                            className='sm:text-right text-xs font-semibold text-primary'
                          >
                            Email
                          </Label>
                          <Input
                            id='email'
                            name='new-staff-email'
                            type='email'
                            // Not a login form: stop password managers filling in the owner's own
                            // email and saved password (which would give the new admin that password).
                            autoComplete='off'
                            value={newStaffEmail}
                            onChange={(e) => setNewStaffEmail(e.target.value)}
                            placeholder='aisha@crystalkairos.coop'
                            className='sm:col-span-3'
                            required
                          />
                        </div>
                        <div className='grid grid-cols-1 sm:grid-cols-4 sm:items-center gap-1.5 sm:gap-4'>
                          <Label
                            htmlFor='pass'
                            className='sm:text-right text-xs font-semibold text-primary'
                          >
                            Password
                          </Label>
                          <Input
                            id='pass'
                            name='new-staff-password'
                            type='password'
                            autoComplete='new-password'
                            value={newStaffPassword}
                            onChange={(e) => setNewStaffPassword(e.target.value)}
                            placeholder='Optional (sends setup link if blank)'
                            className='sm:col-span-3'
                          />
                        </div>
                      </div>
                    </DialogBody>

                    <DialogFooter>
                      <Button
                        type='button'
                        variant='outline'
                        disabled={loading}
                        onClick={() => setIsAddDialogOpen(false)}
                        className='text-xs rounded-sm h-9 px-4'
                      >
                        Cancel
                      </Button>
                      <Button
                        type='submit'
                        disabled={loading}
                        className='bg-primary text-on-primary text-xs font-bold rounded-sm h-9 px-4'
                      >
                        {loading ? 'Creating...' : 'Create staff account'}
                      </Button>
                    </DialogFooter>
                  </form>
                </DialogContent>
              </Dialog>
            )}
          </div>

          {/* Mobile Stacked Cards */}
          <div className='md:hidden space-y-2.5'>
            {staff.map((member) => (
              <Card
                key={member.id}
                className='bg-surface-container-lowest rounded-xl shadow-sm border border-outline-variant/15 p-3.5 space-y-2.5'
              >
                <div className='flex items-start justify-between gap-2'>
                  <div className='flex items-center gap-2.5 min-w-0'>
                    <div className='w-8 h-8 rounded-full bg-surface-container-high text-on-surface flex items-center justify-center font-bold text-xs shrink-0'>
                      {member.name.substring(0, 2).toUpperCase()}
                    </div>
                    <div className='min-w-0'>
                      <div className='font-semibold text-sm text-primary truncate'>
                        {member.name}
                      </div>
                      <div className='text-xs text-muted-foreground truncate'>
                        {member.email}
                      </div>
                    </div>
                  </div>
                  {member.isActive === false ? (
                    <span className='inline-flex items-center px-2 py-0.5 rounded-full bg-error-container text-error text-[10px] font-bold uppercase tracking-wider shrink-0'>
                      Deactivated
                    </span>
                  ) : (
                    <span className='inline-flex items-center px-2 py-0.5 rounded-full bg-success-container text-on-success text-[10px] font-bold uppercase tracking-wider shrink-0'>
                      Active
                    </span>
                  )}
                </div>
                <div className='flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-outline-variant/10'>
                  <div className='flex flex-wrap items-center gap-2 text-xs'>
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                        member.role === 'OWNER'
                          ? 'bg-primary/10 text-primary'
                          : 'bg-surface-container-high text-on-surface'
                      }`}
                    >
                      {member.role === 'OWNER' ? 'Owner' : 'Admin'}
                    </span>
                    <span className='text-muted-foreground'>
                      {member.role === 'OWNER'
                        ? 'All permissions'
                        : `${member.permissions?.length ?? 0} granted`}
                    </span>
                  </div>
                  <div className='flex flex-wrap gap-2'>
                    {isOwner && member.role !== 'OWNER' ? (
                      <Button asChild variant='outline' size='sm' className='h-8 text-xs text-primary'>
                        <Link href={`/admin/settings/staff/${member.id}`}>
                          <Lock className='w-3.5 h-3.5 mr-1' aria-hidden />
                          Security
                        </Link>
                      </Button>
                    ) : null}
                    <Button
                      variant='outline'
                      size='sm'
                      onClick={() => {
                        setSelectedStaffId(member.id)
                        setActiveTab('permissions')
                      }}
                      className='h-8 text-xs text-primary'
                    >
                      <Edit2 className='w-3.5 h-3.5 mr-1' />
                      Permissions
                    </Button>
                  </div>
                </div>
              </Card>
            ))}
          </div>

          {/* Desktop Directory Table */}
          <Card className='hidden md:block bg-surface-container-lowest rounded-xl shadow-sm border border-outline-variant/10 overflow-hidden'>
            <ScrollableTable>
              <table className='w-full text-left border-collapse text-xs'>
                <thead>
                  <tr className='bg-surface-container-low border-b border-outline-variant/20 text-muted-foreground font-bold'>
                    <th className='p-3 uppercase tracking-wider'>
                      Staff Member
                    </th>
                    <th className='p-3 uppercase tracking-wider'>Role</th>
                    <th className='p-3 uppercase tracking-wider'>
                      Granted Permissions
                    </th>
                    <th className='p-3 uppercase tracking-wider'>Status</th>
                    <th className='p-3 uppercase tracking-wider text-right'>
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className='divide-y divide-outline-variant/10 text-primary font-medium'>
                  {staff.map((member) => (
                    <tr
                      key={member.id}
                      className='hover:bg-surface-container-low transition-colors group'
                    >
                      <td className='p-3'>
                        <div className='flex items-center gap-2'>
                          <div className='w-8 h-8 rounded-full bg-surface-container-high text-on-surface flex items-center justify-center font-bold text-xs shrink-0'>
                            {member.name.substring(0, 2).toUpperCase()}
                          </div>
                          <div>
                            <div className='font-semibold text-primary'>
                              {member.name}
                            </div>
                            <div className='text-[10px] text-muted-foreground'>
                              {member.email}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className='p-3'>
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider ${
                            member.role === 'OWNER'
                              ? 'bg-primary/10 text-primary'
                              : 'bg-surface-container-high text-on-surface'
                          }`}
                        >
                          {member.role === 'OWNER'
                            ? 'Owner'
                            : 'Admin'}
                        </span>
                      </td>
                      <td className='p-3 text-xs text-muted-foreground'>
                        {member.role === 'OWNER'
                          ? 'All permissions'
                          : `${member.permissions?.length ?? 0} granted`}
                      </td>
                      <td className='p-3'>
                        {member.isActive === false ? (
                          <span className='inline-flex items-center px-2 py-0.5 rounded-full bg-error-container text-error text-[9px] font-bold uppercase tracking-wider'>
                            Deactivated
                          </span>
                        ) : (
                          <span className='inline-flex items-center px-2 py-0.5 rounded-full bg-success-container text-on-success text-[9px] font-bold uppercase tracking-wider'>
                            Active
                          </span>
                        )}
                      </td>
                      <td className='p-3 text-right whitespace-nowrap'>
                        {isOwner && member.role !== 'OWNER' ? (
                          <Button
                            asChild
                            variant='ghost'
                            size='sm'
                            className='h-7 text-xs text-primary hover:bg-surface-container-high'
                          >
                            <Link href={`/admin/settings/staff/${member.id}`}>
                              <Lock className='w-3.5 h-3.5 mr-1' aria-hidden />
                              Security
                            </Link>
                          </Button>
                        ) : null}
                        <Button
                          variant='ghost'
                          size='sm'
                          onClick={() => {
                            setSelectedStaffId(member.id)
                            setActiveTab('permissions')
                          }}
                          className='h-7 text-xs text-primary hover:bg-surface-container-high'
                        >
                          <Edit2 className='w-3.5 h-3.5 mr-1' />
                          Permissions
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableTable>
          </Card>
        </div>
      )}

      {/* Tab Content: Staff permissions */}
      {activeTab === 'permissions' && (
        <div className='space-y-4 animate-in fade-in duration-200'>
          <div className='space-y-2'>
            <span className='block text-xs font-bold text-primary uppercase tracking-wider'>
              Select Staff Member:
            </span>
            <HorizontalScrollStrip activeKey={selectedStaff?.id ?? null}>
              {staff.map((member) => (
                <Button
                  key={member.id}
                  type='button'
                  size='sm'
                  aria-pressed={selectedStaff?.id === member.id}
                  variant={
                    selectedStaff?.id === member.id ? 'default' : 'outline'
                  }
                  onClick={() => setSelectedStaffId(member.id)}
                  className='text-xs h-8 shrink-0'
                >
                  {member.name} ({member.role})
                </Button>
              ))}
            </HorizontalScrollStrip>
          </div>

          {selectedStaff && (
            <AdminPermissionsEditor
              key={selectedStaff.id}
              staffMember={selectedStaff}
              canEdit={isOwner}
              onSaved={(updatedPermissions) => {
                setStaff((prev) =>
                  prev.map((s) =>
                    s.id === selectedStaff.id
                      ? { ...s, permissions: updatedPermissions }
                      : s,
                  ),
                )
              }}
            />
          )}
        </div>
      )}

      {/* Tab Content: Society Receiving accounts */}
      {activeTab === 'society-accounts' && (
        <div className='space-y-4 animate-in fade-in duration-200'>
          <SocietyBankAccountsManager />
        </div>
      )}

      {/* Tab Content: Society Settings (UF-05) */}
      {canViewSociety && activeTab === 'society' && <SocietySettingsTab isOwner={isOwner} />}
    </div>
  )
}
export default AdminSettingsClient
