/**
 * 人物关系图谱：Cytoscape.js 渲染，节点为人物、边为关系并显示 label。
 * 只负责画图与交互，数据由 CharactersTab 传入；主题色直接读 CSS 变量，切换亮/暗色时重设样式。
 */
import { useEffect, useRef } from 'react'
import cytoscape, { type Core, type ElementDefinition } from 'cytoscape'
import { Maximize2, ZoomIn, ZoomOut } from 'lucide-react'
import { useAppStore } from '../../store/useAppStore'
import type { CharacterRelation, CharacterSummary } from '../../types/api'

interface CharacterGraphProps {
  characters: CharacterSummary[]
  relations: CharacterRelation[]
  /** 点击节点时切到该人物详情 */
  onSelect: (characterId: string) => void
}

function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

/** 节点取人物列表，边取关系；关系里出现但列表没有的人物补一个节点 */
function buildElements(characters: CharacterSummary[], relations: CharacterRelation[]): ElementDefinition[] {
  /** 节点宽度按名字长度算，避免用 cytoscape 已废弃的 width: 'label' */
  const node = (id: string, label: string): ElementDefinition => ({
    data: { id, label, w: Math.max(56, label.length * 17 + 26) },
  })
  const known = new Set(characters.map((character) => character.id))
  const elements: ElementDefinition[] = characters.map((character) => node(character.id, character.name))

  for (const relation of relations) {
    if (!known.has(relation.from_character_id)) {
      known.add(relation.from_character_id)
      elements.push(node(relation.from_character_id, relation.from_name))
    }
    if (!known.has(relation.to_character_id)) {
      known.add(relation.to_character_id)
      elements.push(node(relation.to_character_id, relation.to_name))
    }
    elements.push({
      data: {
        id: `edge-${relation.id}`,
        source: relation.from_character_id,
        target: relation.to_character_id,
        label: relation.label,
      },
    })
  }

  return elements
}

function graphStyle(): cytoscape.StylesheetStyle[] {
  const bg = token('--bg')
  const panel = token('--panel')
  const ink = token('--ink')
  const border = token('--border')
  const muted = token('--muted')
  const info = token('--info')
  const serif = token('--font-serif') || 'serif'
  const sans = token('--font-sans') || 'sans-serif'

  return [
    {
      selector: 'node',
      style: {
        'background-color': panel,
        'border-width': 1,
        'border-color': border,
        label: 'data(label)',
        width: 'data(w)',
        height: 34,
        shape: 'round-rectangle',
        'font-family': serif,
        'font-size': 14,
        color: ink,
        'text-valign': 'center',
        'text-halign': 'center',
      },
    },
    {
      selector: 'node:active',
      style: { 'overlay-color': info, 'overlay-opacity': 0.08, 'overlay-padding': 6 },
    },
    {
      selector: 'node:selected',
      style: { 'border-color': info, 'border-width': 1.5 },
    },
    {
      selector: 'edge',
      style: {
        width: 1,
        'line-color': border,
        'target-arrow-color': border,
        'target-arrow-shape': 'triangle',
        'arrow-scale': 0.8,
        'curve-style': 'bezier',
        label: 'data(label)',
        'font-family': sans,
        'font-size': 10,
        color: muted,
        'text-background-color': bg,
        'text-background-opacity': 1,
        'text-background-padding': '2px',
        'text-rotation': 'autorotate',
      },
    },
  ]
}

export function CharacterGraph({ characters, relations, onSelect }: CharacterGraphProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const cyRef = useRef<Core | null>(null)
  const theme = useAppStore((state) => state.theme)
  const selectRef = useRef(onSelect)
  selectRef.current = onSelect

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const cy = cytoscape({
      container,
      elements: buildElements(characters, relations),
      style: graphStyle(),
      layout: {
        name: 'cose',
        animate: false,
        padding: 36,
        nodeRepulsion: () => 9000,
        idealEdgeLength: () => 110,
        randomize: true,
      },
      minZoom: 0.4,
      maxZoom: 2.5,
      boxSelectionEnabled: false,
      selectionType: 'single',
    })
    cy.on('tap', 'node', (event) => selectRef.current(event.target.id()))
    cy.ready(() => cy.fit(undefined, 28))
    cyRef.current = cy

    const observer = new ResizeObserver(() => cy.resize())
    observer.observe(container)

    return () => {
      observer.disconnect()
      cy.destroy()
      cyRef.current = null
    }
  }, [characters, relations])

  /** 主题切换后重算颜色；Cytoscape 只认具体色值，无法直接用 CSS 变量 */
  useEffect(() => {
    cyRef.current?.style(graphStyle())
  }, [theme])

  const zoomBy = (factor: number) => {
    const cy = cyRef.current
    if (!cy) return
    cy.zoom({ level: cy.zoom() * factor, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } })
  }

  return (
    <div className="relative h-full min-h-[320px] w-full">
      <div ref={containerRef} className="h-full w-full" />

      <div className="pointer-events-none absolute right-2 bottom-2 flex items-center gap-1">
        <p className="mr-1 text-[11px] text-muted">拖拽移动 · 滚轮缩放</p>
        <button
          type="button"
          aria-label="放大"
          onClick={() => zoomBy(1.25)}
          className="pointer-events-auto rounded-md border border-border bg-bg p-1 text-muted hover:text-ink"
        >
          <ZoomIn className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          aria-label="缩小"
          onClick={() => zoomBy(0.8)}
          className="pointer-events-auto rounded-md border border-border bg-bg p-1 text-muted hover:text-ink"
        >
          <ZoomOut className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          aria-label="适配视图"
          onClick={() => cyRef.current?.fit(undefined, 28)}
          className="pointer-events-auto rounded-md border border-border bg-bg p-1 text-muted hover:text-ink"
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  )
}
