import Link from 'next/link'
import { Bell } from 'lucide-react'
import { Button } from '../ui/button'

/** Header bell with the unread in-app notification count (P4-02). */
const NotificationBell = ({ href, unreadCount }: { href: string; unreadCount: number }) => {
  const label = unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'
  return (
    <Button asChild size='icon' variant='outline' className='relative'>
      <Link href={href} aria-label={label} title={label}>
        <Bell />
        {unreadCount > 0 ? (
          <span className='absolute -top-1.5 -right-1.5 min-w-5 h-5 px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center'>
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        ) : null}
      </Link>
    </Button>
  )
}

export default NotificationBell
