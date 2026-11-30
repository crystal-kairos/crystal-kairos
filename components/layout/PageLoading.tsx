import { Skeleton } from '@/components/ui/skeleton'

/** Placeholder shown while a page's server data loads (used by route `loading.tsx` files). */
const PageLoading = () => (
  <div
    className='w-full max-w-5xl mx-auto py-6 flex flex-col gap-4'
    role='status'
    aria-live='polite'
  >
    <span className='sr-only'>Loading…</span>
    <Skeleton className='h-7 w-56 rounded-sm bg-muted-foreground/15' />
    <Skeleton className='h-4 w-80 max-w-full rounded-sm bg-muted-foreground/10' />
    <div className='grid grid-cols-1 md:grid-cols-3 gap-4 mt-2'>
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className='h-28 rounded-md bg-muted-foreground/10' />
      ))}
    </div>
    <Skeleton className='h-64 rounded-md bg-muted-foreground/10' />
  </div>
)

export default PageLoading
