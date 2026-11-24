import { useMemo } from 'react'
import type { Books as BooksData } from '../../server/src/types.ts'
import { sayBooks } from './run/books.ts'

// An engine run's books, there to be opened: every attempt of every seat, what its vendor reported,
// and what it did not.
export function Books({ books }: { books: BooksData }) {
  const said = useMemo(() => sayBooks(books), [books])
  return (
    <details className="run__look run__books">
      <summary>
        The books <span className="run__count">{books.attempts}</span>
      </summary>
      <p className="run__detail">
        {said.head} {said.totals}
      </p>
      <div className="run__scroll">
        <table className="run__table run__table--books">
          <caption>Every attempt</caption>
          <thead>
            <tr>
              <th scope="col">Seat</th>
              <th scope="col">Ran on</th>
              <th scope="col">Task</th>
              <th scope="col">How it ended</th>
              <th scope="col">Time</th>
              <th scope="col">Tokens</th>
              <th scope="col">Cache read</th>
              <th scope="col">Price</th>
              <th scope="col">Refused</th>
            </tr>
          </thead>
          <tbody>
            {said.rows.map((r) => (
              <tr key={r.key}>
                <th scope="row">{r.seat}</th>
                <td>{r.ran}</td>
                <td>{r.task}</td>
                <td>{r.state}</td>
                <td>{r.time}</td>
                <td>{r.tokens}</td>
                <td>{r.cacheRead}</td>
                <td>{r.price}</td>
                <td>{r.refused}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}
