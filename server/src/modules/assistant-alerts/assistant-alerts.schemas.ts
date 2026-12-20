import { z } from 'zod'
import { idString } from '../../shared'

export const alertIdParams = z.object({ alertId: idString('Alert id') })
