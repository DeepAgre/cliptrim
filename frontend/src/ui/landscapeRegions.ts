export type Point = [number, number]
export type TreeRegion = { name: string; points: Point[]; power: number }

// Coordinates follow the photograph, rather than fixed viewport percentages.
export const treeRegions: TreeRegion[] = [
 { name: 'upper-left', power: 1, points: [[0,0],[.55,0],[.55,.07],[.46,.11],[.37,.13],[.32,.21],[.38,.31],[.32,.35],[.24,.3],[.23,.42],[.17,.39],[.12,.48],[.05,.53],[0,.52]] },
 { name: 'upper-right', power: 1, points: [[.69,0],[1,0],[1,.42],[.94,.4],[.91,.34],[.96,.29],[.91,.23],[.78,.25],[.77,.19],[.85,.14],[.71,.1]] },
 { name: 'left-grove', power: .8, points: [[0,.31],[.12,.33],[.16,.42],[.14,.48],[.11,.52],[.13,.59],[.1,.64],[.13,.69],[.12,.75],[0,.76]] },
 { name: 'near-shore', power: .42, points: [[.12,.67],[.2,.65],[.25,.69],[.31,.68],[.38,.71],[.41,.73],[.35,.75],[.27,.75],[.22,.73],[.15,.76]] },
 { name: 'middle-shore', power: .32, points: [[.37,.7],[.39,.68],[.42,.7],[.45,.69],[.47,.71],[.5,.7],[.53,.72],[.56,.71],[.6,.73],[.6,.741],[.37,.75]] },
 { name: 'far-shore', power: .18, points: [[.39,.6],[.42,.6],[.45,.63],[.48,.62],[.53,.66],[.58,.65],[.64,.67],[.69,.64],[.75,.66],[.81,.64],[.88,.66],[.94,.64],[1,.67],[1,.74],[.61,.74],[.58,.7],[.48,.68],[.44,.66]] },
 { name: 'foreground', power: .65, points: [[0,.79],[.08,.81],[.1,.89],[.09,.94],[.17,.98],[.19,1],[0,1]] },
]

export const pond: Point[] = [[.32,.79],[.27,.775],[.22,.77],[.22,.758],[.34,.744],[.61,.735],[1,.735],[1,1],[.44,1],[.39,.96],[.33,.94],[.28,.91],[.2,.905],[.18,.885],[.24,.875],[.3,.855]]

export function insidePolygon(x: number, y: number, points: Point[]) {
 let inside = false
 for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
  const [xi, yi] = points[i], [xj, yj] = points[j]
  if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside
 }
 return inside
}
