// estmere: the one Hermes Desktop plugin every Estmere person has. Features are added as folders under src/features/ and listed below; a feature that
// throws while registering (or an older Desktop that lacks an area it needs) never takes the others down.
//
// Imports the loader allows: `@hermes/plugin-sdk`, `react`, `react/jsx-runtime`.
import * as sdk from '@hermes/plugin-sdk'

import { doubleCardsFeature } from './features/double-cards/index.js'
import { thisDeviceFeature } from './features/hide-this-device/index.js'
import { qboChangeSetsFeature } from './features/qbo-change-sets/index.js'
import { xlsxPreviewFeature } from './features/xlsx-preview/index.js'

export const VERSION = '__VERSION__'

const FEATURES = [qboChangeSetsFeature, doubleCardsFeature, thisDeviceFeature, xlsxPreviewFeature]

export default {
  id: 'estmere',
  name: 'Estmere',
  register(ctx) {
    for (const feature of FEATURES) {
      try {
        feature.register({ ctx, sdk })
      } catch (error) {
        console.error(`[estmere] feature ${feature.id} failed to register`, error)
      }
    }
  }
}
