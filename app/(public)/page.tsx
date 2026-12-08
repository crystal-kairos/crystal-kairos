import LandingPage from '@/components/home/LandingPage'
import { getValidSessionUser } from '@/lib/authz/session-home'

export const metadata = {
  title: 'Crystal Kairos — Digital Cooperative Savings',
  description:
    'Crystal Kairos brings the traditional Ajo/Esusu into the digital age. Transparent, auditable, and built for community trust. Join thousands securing their financial future together.',
}

const HomePage = async () => {
  const validUser = await getValidSessionUser()
  return <LandingPage dashboardHref={validUser?.homePath ?? null} />
}

export default HomePage
