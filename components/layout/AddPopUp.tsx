'use client'

import { ComponentType, ReactElement, SVGProps } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'
import { UserPlus } from 'lucide-react'
import Link from 'next/link'
import { useTranslation } from 'react-i18next'

const AddPopUp = ({ trigger }: { trigger: ReactElement }) => {
  const { t } = useTranslation('admin')

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>

      <DropdownMenuContent className='rounded-md'>
        <AddMenuItem
          href='/admin/members/new'
          Icon={UserPlus}
          label={t('layout.mobile-bottom-bar.add.new-member')}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export default AddPopUp

const AddMenuItem = ({
  href,
  label,
  Icon,
}: {
  href: string
  label: string
  Icon: ComponentType<SVGProps<SVGSVGElement>>
}) => {
  return (
    <DropdownMenuItem asChild>
      <Link
        href={href}
        className='flex items-center gap-2 w-full px-2.5 py-2 rounded-md'
      >
        <Icon />
        <span>{label}</span>
      </Link>
    </DropdownMenuItem>
  )
}
