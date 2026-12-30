import type { NextFunction, Request, Response } from 'express'

// Books is switched on per company (organizations.books_enabled). For a company that has it off, every Books
// route answers as if the space did not exist for them.
export function booksEnabled(req: Request, res: Response, next: NextFunction) {
  if (req.user?.booksEnabled) return next()
  res.status(403).json({ error: 'Books is not switched on for this company' })
}
