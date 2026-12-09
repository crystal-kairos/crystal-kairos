'use client'

import React, { useState } from 'react'
import {
  UserPlus,
  Edit2,
  ShieldCheck,
  Clock,
} from 'lucide-react'
import { Button } from '../ui/button'
import { Card } from '../ui/card'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '../ui/dialog'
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
            Manage administrative access, staff permissions, and system-wide
            notifications.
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
          <Link
            href='/admin/settings/permissions'
            className='text-xs font-bold text-primary underline flex items-center gap-1'
          >
            <ShieldCheck className='w-4 h-4' />
            <span>Full permissions matrix</span>
          </Link>
        </div>
      </div>

      {/* Tab Navigation */}
      <div
        role='tablist'
        aria-label='Settings sections'
        className='border-b border-outline-variant/30 flex gap-6 mb-2 overflow-x-auto whitespace-nowrap'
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
      </div>

      {/* Tab Content: Staff */}
      {activeTab === 'users' && (
        <div className='space-y-4 animate-in fade-in duration-200'>
          {/* Action Bar */}
          <div className='flex justify-between items-center'>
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
                <DialogContent className='sm:max-w-106.25'>
                  <form onSubmit={handleAddStaffSubmit} autoComplete='off'>
                    <DialogHeader>
                      <DialogTitle className='text-primary font-heading font-bold text-base'>
                        Add staff member
                      </DialogTitle>
                      <DialogDescription className='text-xs text-muted-foreground'>
                        Create an administrative staff account. Leave the
                        password blank to send a single-use 24-hour setup link.
                      </DialogDescription>
                    </DialogHeader>

                    <div className='grid gap-4 py-4'>
                      <div className='grid grid-cols-4 items-center gap-4'>
                        <Label
                          htmlFor='name'
                          className='text-right text-xs font-semibold text-primary'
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
                          className='col-span-3 text-xs'
                          required
                        />
                      </div>
                      <div className='grid grid-cols-4 items-center gap-4'>
                        <Label
                          htmlFor='email'
                          className='text-right text-xs font-semibold text-primary'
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
                          className='col-span-3 text-xs'
                          required
                        />
                      </div>
                      <div className='grid grid-cols-4 items-center gap-4'>
                        <Label
                          htmlFor='pass'
                          className='text-right text-xs font-semibold text-primary'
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
                          className='col-span-3 text-xs'
                        />
                      </div>
                    </div>

                    <DialogFooter>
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

          {/* Directory Table */}
          <Card className='bg-surface-container-lowest rounded-xl shadow-sm border border-outline-variant/10 overflow-hidden'>
            <div className='overflow-x-auto'>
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
                      <td className='p-3 text-right'>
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
            </div>
          </Card>
        </div>
      )}

      {/* Tab Content: Staff permissions */}
      {activeTab === 'permissions' && (
        <div className='space-y-4 animate-in fade-in duration-200'>
          <div className='flex flex-wrap items-center gap-2'>
            <span className='text-xs font-bold text-primary uppercase tracking-wider'>
              Select Staff Member:
            </span>
            {staff.map((member) => (
              <Button
                key={member.id}
                type='button'
                size='sm'
                variant={
                  selectedStaff?.id === member.id ? 'default' : 'outline'
                }
                onClick={() => setSelectedStaffId(member.id)}
                className='text-xs h-8'
              >
                {member.name} ({member.role})
              </Button>
            ))}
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
