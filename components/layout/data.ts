import { FacebookIcon, InstagramIcon, TwitterIcon } from './Icons'
import {
  ArrowDownToLine,
  Undo2,
  Banknote,
  Handshake,
  History,
  LayoutDashboard,
  MailPlus,
  Megaphone,
  ReceiptText,
  ScrollText,
  SendHorizontal,
  ShieldAlert,
  ShieldCheck,
  Scale,
  Users,
  UserX,
  Wallet,
} from 'lucide-react'

export const navItems = [
  {
    id: 'about',
    label: 'header.nav_items.about_us',
    href: '/about',
  },
  {
    id: 'loans',
    label: 'header.nav_items.get_a_loan',
    href: '/loans',
  },
  {
    id: 'savings',
    label: 'header.nav_items.join_a_savings',
    href: '/savings',
  },
  {
    id: 'eajo',
    label: 'header.nav_items.start_eajo',
    href: '/eajo',
  },
  {
    id: 'login',
    label: 'header.nav_items.login',
    href: '/login',
  },
  {
    id: 'register',
    label: 'header.nav_items.become_a_member',
    href: '/register',
  },
]

export const socials = [
  {
    id: '1',
    href: 'https://www.facebook.com/crystalkairos',
    Icon: FacebookIcon,
  },
  {
    id: '2',
    href: 'https://www.twitter.com/crystalkairos',
    Icon: TwitterIcon,
  },
  {
    id: '3',
    href: 'https://www.instagram.com/crystalkairos',
    Icon: InstagramIcon,
  },
]

export const quickLinks = [
  {
    id: '1',
    label: 'footer.quick_links.about_us',
    href: '/about-us',
  },
  {
    id: '2',
    label: 'footer.quick_links.about_savings',
    href: '/about-savings',
  },
  {
    id: '3',
    label: 'footer.quick_links.about_eajo',
    href: '/about-eajo',
  },
]

export const support = [
  {
    id: '1',
    label: 'footer.support.help_center',
    href: '/help-center',
  },
  {
    id: '2',
    label: 'footer.support.privacy_policy',
    href: '/privacy-policy',
  },
  {
    id: '3',
    label: 'footer.support.terms_of_service',
    href: '/terms-of-service',
  },
  {
    id: '4',
    label: 'footer.support.faq',
    href: '/faq',
  },
]

export const mapLink =
  'https://www.google.com/maps/search/123,+financial+avenue,+victoria+island+lagos/@6.6834172,3.3559375,11z/data=!3m1!4b1?entry=ttu&g_ep=EgoyMDI2MDIxMS4wIKXMDSoASAFQAw%3D%3D'

export const adminNavItems = [
  {
    id: 'dashboard',
    label: 'layout.sidebar.menu-items.dashboard',
    href: '',
    icon: LayoutDashboard,
  },
  {
    id: 'members',
    label: 'layout.sidebar.menu-items.members',
    href: '/members',
    icon: Users,
  },
  {
    id: 'loans',
    label: 'layout.sidebar.menu-items.loans',
    href: '/loans',
    icon: Banknote,
  },
  {
    id: 'savings',
    label: 'layout.sidebar.menu-items.savings',
    href: '/savings',
    icon: Wallet,
  },
  {
    id: 'eajo',
    label: 'layout.sidebar.menu-items.eajo',
    href: '/eajo',
    icon: Handshake,
  },
  {
    id: 'recovery',
    label: 'layout.sidebar.menu-items.recovery',
    href: '/recovery',
    icon: ShieldAlert,
  },
  {
    // P3-07: one review queue for every member receipt
    id: 'payments',
    label: 'layout.sidebar.menu-items.payments',
    href: '/verification',
    icon: ReceiptText,
  },
  {
    // P3-07: money going out (loan disbursements, savings and e-ajo payouts)
    id: 'payouts',
    label: 'layout.sidebar.menu-items.payouts',
    href: '/disbursements',
    icon: SendHorizontal,
  },
  {
    id: 'wallet-withdrawals',
    label: 'layout.sidebar.menu-items.wallet_withdrawals',
    href: '/wallet-withdrawals',
    icon: ArrowDownToLine,
  },
  {
    // P3-09: reverse payments and payouts; capacity alerts and owner correction tasks
    id: 'reversals',
    label: 'layout.sidebar.menu-items.reversals',
    href: '/reversals',
    icon: Undo2,
  },
  {
    // P3-10: unidentified deposits and bank statement reconciliation
    id: 'reconciliation',
    label: 'layout.sidebar.menu-items.reconciliation',
    href: '/reconciliation',
    icon: Scale,
  },
  {
    // P3-11: member death/exit settlement cases
    id: 'settlements',
    label: 'layout.sidebar.menu-items.settlements',
    href: '/settlements',
    icon: UserX,
  },
  {
    // P4-03: email templates (NOTIFICATIONS_MANAGE)
    id: 'email-templates',
    label: 'layout.sidebar.menu-items.email_templates',
    href: '/notifications/templates',
    icon: MailPlus,
  },
  {
    // P4-05: controlled custom and bulk notifications (NOTIFICATIONS_MANAGE)
    id: 'broadcasts',
    label: 'layout.sidebar.menu-items.broadcasts',
    href: '/notifications/broadcasts',
    icon: Megaphone,
  },
  {
    // P4-07: policy-update drafts and member announcements (POLICY_NOTICES_MANAGE)
    id: 'policy-updates',
    label: 'layout.sidebar.menu-items.policy_updates',
    href: '/policy-updates',
    icon: ScrollText,
  },
  {
    id: 'activity',
    label: 'layout.sidebar.menu-items.activity',
    href: '/activity',
    icon: History,
  },
]

export const userNavItems = [
  {
    id: 'dashboard',
    label: 'layout.sidebar.menu-items.dashboard',
    href: '',
    icon: LayoutDashboard,
  },
  {
    id: 'savings',
    label: 'layout.sidebar.menu-items.my_savings',
    href: '/savings',
    icon: Wallet,
  },
  {
    id: 'loans',
    label: 'layout.sidebar.menu-items.loans',
    href: '/loans',
    icon: Banknote,
  },
  {
    id: 'eajo',
    label: 'layout.sidebar.menu-items.eajo',
    href: '/eajo',
    icon: Handshake,
  },
  {
    id: 'wallet',
    label: 'layout.sidebar.menu-items.wallet',
    href: '/wallet',
    icon: ArrowDownToLine,
  },
  {
    id: 'guarantees',
    label: 'layout.sidebar.menu-items.guarantees',
    href: '/guarantees',
    icon: ShieldCheck,
  },
]
