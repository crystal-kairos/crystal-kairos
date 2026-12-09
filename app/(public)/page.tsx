import LandingPage from '@/components/home/LandingPage'
import { getValidSessionUser } from '@/lib/authz/session-home'

export const metadata = {
  title: 'Crystal Kairos — Digital Cooperative Savings',
  description:
    'Crystal Kairos brings the traditional ajo/esusu online: savings plans, e-ajo groups and loans for members of the cooperative society.',
}

const HomePage = async () => {
  const validUser = await getValidSessionUser()
  return <LandingPage dashboardHref={validUser?.homePath ?? null} />
}

export default HomePage
