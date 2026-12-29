// SVG graph renderer ported from mhutchie/vscode-git-graph v1.4.6 (MIT),
// commit e56379d616f8b0b8ee075497948131c31639f6b1, web/graph.ts.
// Kept close to the upstream Branch/Vertex/Graph structure (whole-graph SVG,
// rounded/angular transitions, shadow paths, current hollow node, lane gradient
// mask, expanded-commit vertical stretching) so multi-lane graphs are never
// clipped by per-row fixed-width SVG cells. See THIRD_PARTY_NOTICES.md.

import type { MhutchieCommitNode } from './types'

export interface Point {
  x: number
  y: number
}

export interface GraphGrid {
  x: number
  y: number
  offsetX: number
  offsetY: number
  expandY: number
}

export interface GraphConfig {
  graphColours: string[]
  graphStyle: 'rounded' | 'angular'
  grid: GraphGrid
}

export interface GraphExpandedRef {
  id: number
}

interface Line {
  p1: Point
  p2: Point
  lockedFirst: boolean
}

interface PlacedLine {
  p1: Point
  p2: Point
  isCommitted: boolean
  lockedFirst: boolean
}

interface UnavailablePoint {
  connectsTo: Vertex | null
  onBranch: Branch
}

const SVG_NS = 'http://www.w3.org/2000/svg'

class Branch {
  private lines: Line[] = []
  private colour: number
  private end = 0
  private numUncommitted = 0

  constructor(colour: number) {
    this.colour = colour
  }

  public addLine(p1: Point, p2: Point, isCommitted: boolean, lockedFirst: boolean): void {
    this.lines.push({ p1, p2, lockedFirst })
    if (isCommitted) {
      if (p2.y < this.numUncommitted) this.numUncommitted = p2.y
    } else {
      this.numUncommitted++
    }
  }

  public getColour(): number {
    return this.colour
  }

  public getEnd(): number {
    return this.end
  }

  public setEnd(end: number): void {
    this.end = end
  }

  public draw(svg: SVGElement, config: GraphConfig, expandAt: number): void {
    const colour = config.graphColours[this.colour % config.graphColours.length]
    let i: number
    let x1: number
    let y1: number
    let x2: number
    let y2: number
    const lines: PlacedLine[] = []
    let curPath = ''
    let curColour = ''
    const d = config.grid.y * (config.graphStyle === 'angular' ? 0.38 : 0.8)

    // Convert branch lines into pixel coordinates, respecting expanded commit extensions.
    for (i = 0; i < this.lines.length; i++) {
      x1 = this.lines[i].p1.x * config.grid.x + config.grid.offsetX
      y1 = this.lines[i].p1.y * config.grid.y + config.grid.offsetY
      x2 = this.lines[i].p2.x * config.grid.x + config.grid.offsetX
      y2 = this.lines[i].p2.y * config.grid.y + config.grid.offsetY

      // If a commit is expanded, stretch the graph for the height of commit details.
      if (expandAt > -1) {
        if (this.lines[i].p1.y > expandAt) {
          // The line starts after the expansion, move the whole line lower.
          y1 += config.grid.expandY
          y2 += config.grid.expandY
        } else if (this.lines[i].p2.y > expandAt) {
          // The line crosses the expansion.
          if (x1 === x2) {
            // Vertical line: extend the endpoint past the expansion.
            y2 += config.grid.expandY
          } else if (this.lines[i].lockedFirst) {
            // Locked to the first point: transition stays in its normal position.
            lines.push({
              p1: { x: x1, y: y1 },
              p2: { x: x2, y: y2 },
              isCommitted: i >= this.numUncommitted,
              lockedFirst: this.lines[i].lockedFirst
            })
            lines.push({
              p1: { x: x2, y: y1 + config.grid.y },
              p2: { x: x2, y: y2 + config.grid.expandY },
              isCommitted: i >= this.numUncommitted,
              lockedFirst: this.lines[i].lockedFirst
            })
            continue
          } else {
            // Locked to the second point: transition moves after the expansion.
            lines.push({
              p1: { x: x1, y: y1 },
              p2: { x: x1, y: y2 - config.grid.y + config.grid.expandY },
              isCommitted: i >= this.numUncommitted,
              lockedFirst: this.lines[i].lockedFirst
            })
            y1 += config.grid.expandY
            y2 += config.grid.expandY
          }
        }
      }
      lines.push({
        p1: { x: x1, y: y1 },
        p2: { x: x2, y: y2 },
        isCommitted: i >= this.numUncommitted,
        lockedFirst: this.lines[i].lockedFirst
      })
    }

    // Simplify consecutive straight lines by removing the middle point.
    i = 0
    while (i < lines.length - 1) {
      if (
        lines[i].p1.x === lines[i].p2.x &&
        lines[i].p2.x === lines[i + 1].p1.x &&
        lines[i + 1].p1.x === lines[i + 1].p2.x &&
        lines[i].p2.y === lines[i + 1].p1.y &&
        lines[i].isCommitted === lines[i + 1].isCommitted
      ) {
        lines[i].p2.y = lines[i + 1].p2.y
        lines.splice(i + 1, 1)
      } else {
        i++
      }
    }

    // Iterate through all lines, producing and adding the svg paths to the DOM.
    for (i = 0; i < lines.length; i++) {
      x1 = lines[i].p1.x
      y1 = lines[i].p1.y
      x2 = lines[i].p2.x
      y2 = lines[i].p2.y

      if (curPath !== '' && i > 0 && lines[i].isCommitted !== lines[i - 1].isCommitted) {
        this.drawPath(svg, curPath, curColour)
        curPath = ''
        curColour = ''
      }

      if (curPath === '' || (i > 0 && (x1 !== lines[i - 1].p2.x || y1 !== lines[i - 1].p2.y))) {
        curPath += 'M' + x1.toFixed(0) + ',' + y1.toFixed(1)
      }

      if (curColour === '') curColour = lines[i].isCommitted ? colour : '#808080'

      if (x1 === x2) {
        curPath += 'L' + x2.toFixed(0) + ',' + y2.toFixed(1)
      } else if (config.graphStyle === 'angular') {
        curPath +=
          'L' +
          (lines[i].lockedFirst
            ? x2.toFixed(0) + ',' + (y2 - d).toFixed(1)
            : x1.toFixed(0) + ',' + (y1 + d).toFixed(1)) +
          'L' +
          x2.toFixed(0) +
          ',' +
          y2.toFixed(1)
      } else {
        curPath +=
          'C' +
          x1.toFixed(0) +
          ',' +
          (y1 + d).toFixed(1) +
          ' ' +
          x2.toFixed(0) +
          ',' +
          (y2 - d).toFixed(1) +
          ' ' +
          x2.toFixed(0) +
          ',' +
          y2.toFixed(1)
      }
    }

    this.drawPath(svg, curPath, curColour)
  }

  private drawPath(svg: SVGElement, path: string, colour: string): void {
    if (!path) return
    const doc = svg.ownerDocument || document
    const line1 = doc.createElementNS(SVG_NS, 'path')
    const line2 = doc.createElementNS(SVG_NS, 'path')
    line1.setAttribute('class', 'shaddow')
    line1.setAttribute('d', path)
    line2.setAttribute('class', 'line')
    line2.setAttribute('d', path)
    line2.setAttribute('stroke', colour)
    svg.appendChild(line1)
    svg.appendChild(line2)
  }
}

class Vertex {
  private x = 0
  private y: number
  private parents: Vertex[] = []
  private nextParent = 0
  private onBranch: Branch | null = null
  private isCommitted = true
  private isCurrent = false
  private nextX = 0
  private connections: UnavailablePoint[] = []

  constructor(y: number) {
    this.y = y
  }

  public addParent(vertex: Vertex): void {
    this.parents.push(vertex)
  }
  public hasParents(): boolean {
    return this.parents.length > 0
  }
  public getNextParent(): Vertex | null {
    if (this.nextParent < this.parents.length) return this.parents[this.nextParent]
    return null
  }
  public getLastParent(): Vertex | null {
    if (this.nextParent < 1) return null
    return this.parents[this.nextParent - 1]
  }
  public registerParentProcessed(): void {
    this.nextParent++
  }
  public isMerge(): boolean {
    return this.parents.length > 1
  }

  public addToBranch(branch: Branch, x: number): void {
    if (this.onBranch === null) {
      this.onBranch = branch
      this.x = x
    }
  }
  public isNotOnBranch(): boolean {
    return this.onBranch === null
  }
  public isOnThisBranch(branch: Branch): boolean {
    return this.onBranch === branch
  }
  public getBranch(): Branch | null {
    return this.onBranch
  }

  public getPoint(): Point {
    return { x: this.x, y: this.y }
  }
  public getNextPoint(): Point {
    return { x: this.nextX, y: this.y }
  }
  public getIsCommitted(): boolean {
    return this.isCommitted
  }

  public getPointConnectingTo(vertex: Vertex | null, onBranch: Branch): Point | null {
    for (let i = 0; i < this.connections.length; i++) {
      if (this.connections[i].connectsTo === vertex && this.connections[i].onBranch === onBranch) {
        return { x: i, y: this.y }
      }
    }
    return null
  }
  public registerUnavailablePoint(x: number, connectsToVertex: Vertex | null, onBranch: Branch): void {
    if (x === this.nextX) {
      this.nextX = x + 1
      this.connections[x] = { connectsTo: connectsToVertex, onBranch }
    }
  }

  public getColour(): number {
    return this.onBranch !== null ? this.onBranch.getColour() : 0
  }
  public setNotCommited(): void {
    this.isCommitted = false
  }
  public setCurrent(): void {
    this.isCurrent = true
  }
  public draw(svg: SVGElement, config: GraphConfig, expandOffset: boolean): void {
    if (this.onBranch === null) return
    const doc = svg.ownerDocument || document
    const circle = doc.createElementNS(SVG_NS, 'circle')
    const colour = this.isCommitted
      ? config.graphColours[this.onBranch.getColour() % config.graphColours.length]
      : '#808080'
    circle.setAttribute('cx', (this.x * config.grid.x + config.grid.offsetX).toString())
    circle.setAttribute('cy', (this.y * config.grid.y + config.grid.offsetY + (expandOffset ? config.grid.expandY : 0)).toString())
    circle.setAttribute('r', '4')
    if (this.isCurrent) {
      circle.setAttribute('class', 'current')
      circle.setAttribute('stroke', colour)
    } else {
      circle.setAttribute('fill', colour)
    }
    svg.appendChild(circle)
  }
}

export class Graph {
  private config: GraphConfig
  private doc: Document
  private svg: SVGElement
  private svgGroup: SVGGElement | null = null
  private svgMaskRect: SVGRectElement
  private svgGradientStop1: SVGStopElement
  private svgGradientStop2: SVGStopElement
  private maxWidth = -1

  private vertices: Vertex[] = []
  private branches: Branch[] = []
  private availableColours: number[] = []

  constructor(doc: Document, id: string, config: GraphConfig) {
    this.doc = doc
    this.config = config

    const container = doc.getElementById(id)
    if (!container) throw new Error('Graph container #' + id + ' was not found')
    const defs = doc.createElementNS(SVG_NS, 'defs')
    const linearGradient = doc.createElementNS(SVG_NS, 'linearGradient')
    const mask = doc.createElementNS(SVG_NS, 'mask')
    this.svg = doc.createElementNS(SVG_NS, 'svg') as SVGElement
    this.svgMaskRect = doc.createElementNS(SVG_NS, 'rect') as SVGRectElement
    this.svgGradientStop1 = doc.createElementNS(SVG_NS, 'stop') as SVGStopElement
    this.svgGradientStop2 = doc.createElementNS(SVG_NS, 'stop') as SVGStopElement

    linearGradient.setAttribute('id', 'GraphGradient')
    this.svgGradientStop1.setAttribute('stop-color', 'white')
    linearGradient.appendChild(this.svgGradientStop1)
    this.svgGradientStop2.setAttribute('stop-color', 'black')
    linearGradient.appendChild(this.svgGradientStop2)
    defs.appendChild(linearGradient)
    mask.setAttribute('id', 'GraphMask')
    this.svgMaskRect.setAttribute('fill', 'url(#GraphGradient)')
    mask.appendChild(this.svgMaskRect)
    defs.appendChild(mask)
    this.svg.appendChild(defs)
    this.setDimensions(0, 0)
    container.appendChild(this.svg)
  }

  public loadCommits(
    commits: MhutchieCommitNode[],
    commitHead: string | null,
    commitLookup: Record<string, number>
  ): void {
    this.vertices = []
    this.branches = []
    this.availableColours = []

    let i: number
    for (i = 0; i < commits.length; i++) {
      this.vertices.push(new Vertex(i))
    }
    for (i = 0; i < commits.length; i++) {
      const parents = commits[i].parentHashes || []
      for (let j = 0; j < parents.length; j++) {
        if (typeof commitLookup[parents[j]] === 'number') {
          this.vertices[i].addParent(this.vertices[commitLookup[parents[j]]])
        }
      }
    }

    if (commits.length > 0) {
      if (commits[0].hash === '*') {
        this.vertices[0].setCurrent()
        this.vertices[0].setNotCommited()
      } else if (commitHead !== null && typeof commitLookup[commitHead] === 'number') {
        this.vertices[commitLookup[commitHead]].setCurrent()
      }
    }

    while ((i = this.findStart()) !== -1) {
      this.determinePath(i)
    }
  }

  public render(expandedCommit: GraphExpandedRef | null): void {
    const group = this.doc.createElementNS(SVG_NS, 'g') as SVGGElement
    const width = this.getWidth()
    group.setAttribute('mask', 'url(#GraphMask)')

    for (let i = 0; i < this.branches.length; i++) {
      this.branches[i].draw(group as unknown as SVGElement, this.config, expandedCommit !== null ? expandedCommit.id : -1)
    }
    for (let i = 0; i < this.vertices.length; i++) {
      this.vertices[i].draw(group as unknown as SVGElement, this.config, expandedCommit !== null && i > expandedCommit.id)
    }

    if (this.svgGroup !== null) this.svg.removeChild(this.svgGroup)
    this.svg.appendChild(group)
    this.svgGroup = group
    this.setDimensions(width, this.getHeight(expandedCommit))
    this.applyMaxWidth(width)
  }

  public clear(): void {
    if (this.svgGroup !== null) {
      this.svg.removeChild(this.svgGroup)
      this.svgGroup = null
      this.setDimensions(0, 0)
    }
  }

  public getWidth(): number {
    let x = 0
    for (let i = 0; i < this.vertices.length; i++) {
      const p = this.vertices[i].getNextPoint()
      if (p.x > x) x = p.x
    }
    return x * this.config.grid.x
  }

  public getHeight(expandedCommit: GraphExpandedRef | null): number {
    return (
      this.vertices.length * this.config.grid.y +
      this.config.grid.offsetY -
      this.config.grid.y / 2 +
      (expandedCommit !== null ? this.config.grid.expandY : 0)
    )
  }

  public getVertexColour(v: number): number {
    return this.vertices[v].getColour() % this.config.graphColours.length
  }

  public limitMaxWidth(maxWidth: number): void {
    this.maxWidth = maxWidth
    this.applyMaxWidth(this.getWidth())
  }

  private setDimensions(width: number, height: number): void {
    this.svg.setAttribute('width', width.toString())
    this.svg.setAttribute('height', height.toString())
    this.svg.setAttribute('viewBox', '0 0 ' + width.toString() + ' ' + height.toString())
    this.svgMaskRect.setAttribute('width', width.toString())
    this.svgMaskRect.setAttribute('height', height.toString())
  }

  private applyMaxWidth(width: number): void {
    let offset1 = 1
    let offset2 = 1
    if (this.maxWidth > -1 && width > 0) {
      offset1 = Math.max(0, Math.min(1, (this.maxWidth - 12) / width))
      offset2 = Math.max(0, Math.min(1, this.maxWidth / width))
    }
    this.svgGradientStop1.setAttribute('offset', offset1.toString())
    this.svgGradientStop2.setAttribute('offset', offset2.toString())
  }

  private determinePath(startAt: number): void {
    let i = startAt
    let vertex = this.vertices[i]
    let parentVertex = this.vertices[i].getNextParent()
    let lastPoint = vertex.isNotOnBranch() ? vertex.getNextPoint() : vertex.getPoint()
    let curPoint: Point

    if (parentVertex !== null && vertex.isMerge() && !vertex.isNotOnBranch() && !parentVertex.isNotOnBranch()) {
      // Branch is a merge between two vertices already on branches.
      let foundPointToParent = false
      const parentBranch = parentVertex.getBranch() as Branch
      for (i = startAt + 1; i < this.vertices.length; i++) {
        const connecting = this.vertices[i].getPointConnectingTo(parentVertex, parentBranch)
        if (connecting !== null) {
          curPoint = connecting
          foundPointToParent = true
        } else {
          curPoint = this.vertices[i].getNextPoint()
        }
        parentBranch.addLine(
          lastPoint,
          curPoint,
          vertex.getIsCommitted(),
          !foundPointToParent && this.vertices[i] !== parentVertex ? lastPoint.x < curPoint.x : true
        )
        this.vertices[i].registerUnavailablePoint(curPoint.x, parentVertex, parentBranch)
        lastPoint = curPoint

        if (foundPointToParent) {
          vertex.registerParentProcessed()
          break
        }
      }
    } else {
      // Branch is normal.
      const branch = new Branch(this.getAvailableColour(startAt))
      vertex.addToBranch(branch, lastPoint.x)
      vertex.registerUnavailablePoint(lastPoint.x, vertex, branch)
      for (i = startAt + 1; i < this.vertices.length; i++) {
        curPoint =
          parentVertex === this.vertices[i] && !parentVertex.isNotOnBranch()
            ? this.vertices[i].getPoint()
            : this.vertices[i].getNextPoint()
        branch.addLine(lastPoint, curPoint, vertex.getIsCommitted(), lastPoint.x < curPoint.x)
        this.vertices[i].registerUnavailablePoint(curPoint.x, parentVertex, branch)
        lastPoint = curPoint

        if (parentVertex === this.vertices[i]) {
          vertex.registerParentProcessed()
          const parentVertexOnBranch = !parentVertex.isNotOnBranch()
          parentVertex.addToBranch(branch, curPoint.x)
          vertex = parentVertex
          parentVertex = vertex.getNextParent()
          if (parentVertexOnBranch) break
        }
      }
      branch.setEnd(i)
      this.branches.push(branch)
      this.availableColours[branch.getColour()] = i
    }
  }

  private findStart(): number {
    for (let i = 0; i < this.vertices.length; i++) {
      if (this.vertices[i].getNextParent() !== null || this.vertices[i].isNotOnBranch()) return i
    }
    return -1
  }

  private getAvailableColour(startAt: number): number {
    for (let i = 0; i < this.availableColours.length; i++) {
      if (startAt > this.availableColours[i]) {
        return i
      }
    }
    this.availableColours.push(0)
    return this.availableColours.length - 1
  }
}
