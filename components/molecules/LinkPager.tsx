import Link from 'next/link'
import { Button } from '@/components/ui/button'

/**
 * Previous/next links for a server-paginated list (P5-03). The page number lives in the URL, so
 * the server renders each page and back/forward and shared links work.
 */
export function LinkPager({
  page,
  totalPages,
  total,
  noun,
  hrefFor,
}: {
  page: number
  totalPages: number
  total: number
  /** e.g. "loan(s)" */
  noun: string
  hrefFor: (page: number) => string
}) {
  const last = Math.max(1, totalPages)
  return (
    <nav aria-label='Pagination' className='flex items-center justify-between gap-3 text-xs text-muted-foreground'>
      <span>
        {total} {noun} · page {Math.min(page, last)} of {last}
      </span>
      <div className='flex gap-2'>
        {page > 1 ? (
          <Button asChild size='sm' variant='outline'>
            <Link href={hrefFor(Math.min(last, page - 1))}>Previous</Link>
          </Button>
        ) : (
          <Button size='sm' variant='outline' disabled>
            Previous
          </Button>
        )}
        {page < last ? (
          <Button asChild size='sm' variant='outline'>
            <Link href={hrefFor(page + 1)}>Next</Link>
          </Button>
        ) : (
          <Button size='sm' variant='outline' disabled>
            Next
          </Button>
        )}
      </div>
    </nav>
  )
}
