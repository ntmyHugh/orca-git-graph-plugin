/*
 * Swimlane layout algorithm ported from Visual Studio Code:
 *   src/vs/workbench/contrib/scm/browser/scmHistory.ts (toISCMHistoryItemViewModelArray)
 *   https://github.com/microsoft/vscode
 * Copyright (c) Microsoft Corporation. Licensed under the MIT License.
 */

import type { SwimlaneNode } from './model'

export interface LayoutCommit {
  hash: string
  parents: string[]
  refs: { id: string }[]
  isHead: boolean
}

export interface LayoutResult {
  inputSwimlanes: SwimlaneNode[]
  outputSwimlanes: SwimlaneNode[]
  kind: 'HEAD' | 'node'
}

/** Branch/lane colours, matching the VSCode Git Graph (mhutchie) default palette. */
export const GRAPH_COLORS = [
  '#0085d9',
  '#d9008f',
  '#00d90a',
  '#d98500',
  '#a300d9',
  '#ff0000',
  '#00d9d9',
  '#d9d900'
]

function cloneNode(node: SwimlaneNode): SwimlaneNode {
  return { id: node.id, color: node.color }
}

function rot(value: number, modulus: number): number {
  return ((value % modulus) + modulus) % modulus
}

export function computeGraphLayout(
  commits: LayoutCommit[],
  colorMap: Map<string, string>,
  palette: string[] = GRAPH_COLORS
): LayoutResult[] {
  let colorIndex = -1
  const results: LayoutResult[] = []

  const labelColor = (commit: LayoutCommit): string | undefined => {
    for (const ref of commit.refs) {
      const color = colorMap.get(ref.id)
      if (color !== undefined) return color
    }
    return undefined
  }

  for (const commit of commits) {
    const previous = results.length > 0 ? results[results.length - 1].outputSwimlanes : []
    const inputSwimlanes = previous.map(cloneNode)
    const outputSwimlanes: SwimlaneNode[] = []
    let firstParentAdded = false

    // Add first parent to the output
    if (commit.parents.length > 0) {
      for (const node of inputSwimlanes) {
        if (node.id === commit.hash) {
          if (!firstParentAdded) {
            outputSwimlanes.push({
              id: commit.parents[0],
              color: labelColor(commit) ?? node.color
            })
            firstParentAdded = true
          }
          continue
        }
        outputSwimlanes.push(cloneNode(node))
      }
    }

    // Add unprocessed parent(s) to the output (octopus merges can have two or more).
    // A duplicate parent hash (or a parent already tracked by another swimlane) must not
    // open a second identical lane.
    for (let i = firstParentAdded ? 1 : 0; i < commit.parents.length; i++) {
      const parentId = commit.parents[i]
      if (outputSwimlanes.some((node) => node.id === parentId)) continue
      let color: string | undefined
      if (i === 0) {
        color = labelColor(commit)
      } else {
        color = outputSwimlanes.find((node) => node.id === parentId)?.color
        if (!color) {
          const parentCommit = commits.find((item) => item.hash === parentId)
          color = parentCommit ? labelColor(parentCommit) : undefined
        }
      }
      if (!color) {
        const used = new Set(outputSwimlanes.map((node) => node.color))
        let chosen: string | undefined
        for (let attempt = 0; attempt < palette.length; attempt++) {
          colorIndex = rot(colorIndex + 1, palette.length)
          const candidate = palette[colorIndex]
          if (!used.has(candidate)) {
            chosen = candidate
            break
          }
        }
        if (!chosen) {
          colorIndex = rot(colorIndex + 1, palette.length)
          chosen = palette[colorIndex]
        }
        color = chosen
      }
      outputSwimlanes.push({ id: parentId, color })
    }

    results.push({
      inputSwimlanes,
      outputSwimlanes,
      kind: commit.isHead ? 'HEAD' : 'node'
    })
  }

  return results
}

