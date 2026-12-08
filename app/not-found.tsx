import { Button } from '@/components/ui/button'
import { getValidSessionUser } from '@/lib/authz/session-home'
import { ReturnHomeLink } from '@/components/common/ReturnHomeLink'

const NotFound = async () => {
  const validUser = await getValidSessionUser()
  const homeHref = validUser?.homePath ?? '/'

  return (
    <div className='min-h-dvh flex flex-col gap-4 justify-center items-center p-6 text-center'>
      <h1 className='text-2xl font-bold text-foreground'>Page Not Found</h1>
      <p className='text-sm text-muted-foreground max-w-md'>
        The page or record you are looking for does not exist or may have been
        moved.
      </p>
      <Button asChild variant='default'>
        <ReturnHomeLink href={homeHref} />
      </Button>
    </div>
  )
}

export default NotFound
