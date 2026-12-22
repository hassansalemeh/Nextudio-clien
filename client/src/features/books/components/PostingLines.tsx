import styles from '../Books.module.css'
import { money } from '../format'
import type { PostingRow } from '../format'

// The double-entry posting of one entry: what is debited and what is credited, with the account codes
function PostingLines({ rows, title = 'Posting' }: { rows: PostingRow[]; title?: string }) {
  if (rows.length === 0) return null
  return (
    <div className={styles.posting}>
      <div className={styles.postingTitle}>{title}</div>
      <table>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              <td className={styles.side}>{row.side}</td>
              <td>{row.code} · {row.name}</td>
              <td className={styles.amount}>{Number(row.amount) > 0 ? money(row.amount) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default PostingLines
