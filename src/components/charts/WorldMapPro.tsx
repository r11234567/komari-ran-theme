import { memo } from 'react'
/**
 * WorldMapPro — 独立 map.html 页面专属的"华丽版"世界地图。
 *
 * 设计原则:
 *   - 数据驱动而非装饰驱动 — 节点位置是主角,装饰服务于数据
 *   - 双主题(ran-night / ran-mist)下都得能看清,所有颜色走 CSS 变量
 *     或 color-mix 派生
 *   - 控制克制 — 装饰元素叠加不超过节点点位的视觉权重
 *
 * 渲染栈:
 *   - geoNaturalEarth1 投影(平衡,极地不夸张变形)
 *   - SVG 单文件:海洋背景 + 经纬网格 + 国家路径 + 节点点位 + 当前节点
 *     脉冲(SMIL animate)+ HUD 装饰
 *   - 平移/缩放:鼠标拖拽 + 滚轮 + 角落 +/- 按钮,纯 SVG transform 实现
 *     (不引入 d3-zoom,体积更可控)
 *
 * 节点坐标:
 *   - 优先 nodeToLonLat 抽 node.name 里的中文城市
 *   - fallback 到 region 国家中心
 *   - 同坐标重叠时按列表 index 做小幅 jitter,避免完全堆叠
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { feature } from 'topojson-client'
import type { Topology } from 'topojson-specification'
import type { Feature, FeatureCollection, Geometry, GeoJsonProperties } from 'geojson'
import { geoNaturalEarth1, geoPath, geoGraticule10 } from 'd3-geo'
import topo from 'world-atlas/countries-110m.json'
import type { KomariNode, KomariRecord } from '@/types/komari'
import { useIsMobile } from '@/hooks/useMediaQuery'
import { nodeToLonLat, nodeToCityLabel } from '@/utils/cities'
import { regionToISO } from '@/utils/region'
import { Etch } from '@/components/atoms/Etch'

interface Props {
  nodes: KomariNode[]
  records: Record<string, KomariRecord>
  /** Optional: highlight one node as ACTIVE PROBE (cyan + sustained pulse). */
  activeUuid?: string
  /** SVG drawing surface size — typical: 1000x500 for natural-earth aspect. */
  width?: number
  height?: number
}

// 解析 topojson 一次,模块作用域缓存(MapApp 重渲染时不重算)
const COUNTRIES = feature(
  topo as unknown as Topology,
  (topo as unknown as Topology).objects.countries,
) as FeatureCollection<Geometry, GeoJsonProperties>

// 经纬网格 — 每 30°
const GRATICULE = geoGraticule10()

interface PlottedNode {
  uuid: string
  name: string
  region?: string
  online: boolean
  city?: string
  lon: number
  lat: number
  /** 投影后的 SVG 坐标 */
  x: number
  y: number
}

function WorldMapPro_({
  nodes,
  records,
  activeUuid,
  width = 1000,
  height = 500,
}: Props) {
  const isMobile = useIsMobile()

  // === 平移 / 缩放状态 ===
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [isDragging, setIsDragging] = useState(false)
  const [hoverUuid, setHoverUuid] = useState<string | null>(null)
  const [selectedUuid, setSelectedUuid] = useState<string | null>(null)
  const [pointerLonLat, setPointerLonLat] = useState<[number, number] | null>(null)
  const dragRef = useRef<{ x: number; y: number; px: number; py: number; pointerId: number; captured: boolean } | null>(null)
  const dragMovedRef = useRef(false)
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map())
  const pinchRef = useRef<{
    dist: number
    zoom: number
    pan: { x: number; y: number }
    midX: number
    midY: number
  } | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)

  // === 投影 — 适配 SVG 尺寸 ===
  // 旋转 -150° 让 150°E 经线落在地图中央 → 中国/东亚位于中央,
  // 太平洋两岸(亚洲东部 + 美洲西部)同屏可见。注意 rotate 用负值
  // 是因为 d3-geo 里 rotate 是"把世界往哪个方向反向转"。
  // 副作用:跨 ±180° 经线的国家(俄罗斯远东、美国阿拉斯加、斐济、
  // 新西兰)多边形可能被切割成横穿地图的窄条,但 110m 数据集里
  // 这种情况影响很小,视觉上可接受。
  const projection = useMemo(
    () =>
      geoNaturalEarth1()
        .rotate([-150, 0])
        .fitSize([width, height], COUNTRIES),
    [width, height],
  )
  const pathFn = useMemo(() => geoPath(projection), [projection])

  // === 国家路径 — 一次计算 ===
  const countryPaths = useMemo(() => {
    return COUNTRIES.features
      .map((f, i) => {
        const d = pathFn(f as Feature<Geometry>)
        if (!d) return null
        return { id: f.id ?? i, name: (f.properties?.name as string) ?? '', d }
      })
      .filter((x): x is { id: string | number; name: string; d: string } => x !== null)
  }, [pathFn])

  const graticulePath = useMemo(() => pathFn(GRATICULE) ?? '', [pathFn])

  // === 节点投影 + jitter 避免重叠 ===
  const plotted: PlottedNode[] = useMemo(() => {
    const result: PlottedNode[] = []
    const seen = new Map<string, number>() // 同坐标计数
    for (const n of nodes) {
      const lonLat = nodeToLonLat(n)
      if (!lonLat) continue
      const key = `${lonLat[0].toFixed(2)},${lonLat[1].toFixed(2)}`
      const idx = seen.get(key) ?? 0
      seen.set(key, idx + 1)

      // 同坐标节点做小幅 jitter — 螺旋分布
      const jitterRadius = idx === 0 ? 0 : Math.min(idx * 0.6, 3.0)
      const jitterAngle = idx * 2.4
      const lon = lonLat[0] + Math.cos(jitterAngle) * jitterRadius
      const lat = lonLat[1] + Math.sin(jitterAngle) * jitterRadius

      const xy = projection([lon, lat])
      if (!xy) continue
      const rec = records[n.uuid]
      result.push({
        uuid: n.uuid,
        name: n.name ?? '—',
        region: n.region,
        online: !!rec?.online,
        city: nodeToCityLabel(n),
        lon,
        lat,
        x: xy[0],
        y: xy[1],
      })
    }
    return result
  }, [nodes, records, projection])

  // 当前节点高亮(在线 fallback)
  const active = plotted.find((p) => p.uuid === activeUuid)
  const hovered = plotted.find((p) => p.uuid === hoverUuid)
  const selected = plotted.find((p) => p.uuid === selectedUuid)
  const desktopTooltip = !isMobile ? (hovered ?? selected) : undefined

  // === 缩放限位与中心锚定 ===
  const clampPan = (nextPan: { x: number; y: number }, nextZoom: number) => ({
    x: Math.min(0, Math.max(width * (1 - nextZoom), nextPan.x)),
    y: Math.min(0, Math.max(height * (1 - nextZoom), nextPan.y)),
  })

  const zoomTo = (nextZoomRaw: number, anchorX = width / 2, anchorY = height / 2) => {
    const nextZoom = Math.max(1, Math.min(8, nextZoomRaw))
    if (nextZoom <= 1) {
      setZoom(1)
      setPan({ x: 0, y: 0 })
      return
    }
    const worldX = (anchorX - pan.x) / zoom
    const worldY = (anchorY - pan.y) / zoom
    const nextPan = clampPan(
      { x: anchorX - worldX * nextZoom, y: anchorY - worldY * nextZoom },
      nextZoom,
    )
    setZoom(nextZoom)
    setPan(nextPan)
  }

  const clientToSvg = (clientX: number, clientY: number): [number, number] => {
    if (!svgRef.current) return [width / 2, height / 2]
    const r = svgRef.current.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) return [width / 2, height / 2]
    return [((clientX - r.left) / r.width) * width, ((clientY - r.top) / r.height) * height]
  }

  // === 拖拽 / 双指捏合缩放事件 ===
  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.pointerType === 'touch') {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (pointersRef.current.size === 2) {
        const pts = Array.from(pointersRef.current.values())
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)
        const [midX, midY] = clientToSvg((pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2)
        pinchRef.current = { dist: Math.max(1, dist), zoom, pan, midX, midY }
        dragRef.current = null
        dragMovedRef.current = true
        setIsDragging(false)
        try {
          ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
        } catch {
          /* ignore */
        }
        return
      }
      if (zoom <= 1) {
        // Unzoomed on mobile: allow single-finger vertical scroll without hijacking the page.
        dragRef.current = null
        dragMovedRef.current = false
        return
      }
    }

    dragMovedRef.current = false
    dragRef.current = { x: pan.x, y: pan.y, px: e.clientX, py: e.clientY, pointerId: e.pointerId, captured: false }
  }

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.pointerType === 'touch' && pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    }

    // Mouse hover readout
    if (e.pointerType !== 'touch' && svgRef.current) {
      const [sx, sy] = clientToSvg(e.clientX, e.clientY)
      const wx = (sx - pan.x) / zoom
      const wy = (sy - pan.y) / zoom
      const lonLat = projection.invert?.([wx, wy]) ?? null
      setPointerLonLat(lonLat as [number, number] | null)
    }

    if (pointersRef.current.size === 2 && pinchRef.current && svgRef.current) {
      const pts = Array.from(pointersRef.current.values())
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)
      const base = pinchRef.current
      const nextZoom = Math.max(1, Math.min(8, base.zoom * (dist / base.dist)))
      if (nextZoom <= 1) {
        setZoom(1)
        setPan({ x: 0, y: 0 })
      } else {
        const [midX, midY] = clientToSvg((pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2)
        const worldX = (base.midX - base.pan.x) / base.zoom
        const worldY = (base.midY - base.pan.y) / base.zoom
        setZoom(nextZoom)
        setPan(
          clampPan(
            { x: midX - worldX * nextZoom, y: midY - worldY * nextZoom },
            nextZoom,
          ),
        )
      }
      return
    }

    if (!dragRef.current || !svgRef.current) return
    const rawDx = e.clientX - dragRef.current.px
    const rawDy = e.clientY - dragRef.current.py
    if (Math.hypot(rawDx, rawDy) <= 4) return

    dragMovedRef.current = true
    if (!dragRef.current.captured) {
      dragRef.current.captured = true
      setIsDragging(true)
      try {
        ;(e.currentTarget as Element).setPointerCapture(dragRef.current.pointerId)
      } catch {
        /* ignore */
      }
    }

    const r = svgRef.current.getBoundingClientRect()
    const scaleX = r.width > 0 ? width / r.width : 1
    const scaleY = r.height > 0 ? height / r.height : 1
    setPan(
      clampPan(
        { x: dragRef.current.x + rawDx * scaleX, y: dragRef.current.y + rawDy * scaleY },
        zoom,
      ),
    )
  }

  const onPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    pointersRef.current.delete(e.pointerId)
    if (pointersRef.current.size < 2) {
      pinchRef.current = null
    }
    const wasCaptured = dragRef.current?.captured
    dragRef.current = null
    setIsDragging(false)
    if (wasCaptured || pointersRef.current.size > 0) {
      try {
        ;(e.currentTarget as Element).releasePointerCapture(e.pointerId)
      } catch {
        /* ignore */
      }
    }
  }

  const onWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    e.preventDefault()
    const delta = e.deltaY > 0 ? 0.9 : 1.1
    const [ax, ay] = clientToSvg(e.clientX, e.clientY)
    zoomTo(zoom * delta, ax, ay)
  }

  const reset = () => {
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }

  const toggleSelectNode = (uuid: string, e: React.MouseEvent) => {
    e.stopPropagation()
    if (dragMovedRef.current) return
    setSelectedUuid((prev) => (prev === uuid ? null : uuid))
  }

  // === Boot scan-line sweep — 启动时一次性扫描动画 ===
  const [bootDone, setBootDone] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setBootDone(true), 1400)
    return () => clearTimeout(t)
  }, [])

  // === 国家 hover 高亮 ===
  const [hoverCountry, setHoverCountry] = useState<string | null>(null)
  const nodesByCountry = useMemo(() => {
    const m = new Map<string, number>()
    for (const n of nodes) {
      const iso = regionToISO(n.region)
      if (!iso) continue
      m.set(iso, (m.get(iso) ?? 0) + 1)
    }
    return m
  }, [nodes])

  // ISO-2 ↔ topojson numeric id 映射
  // topojson 用 ISO-3166-1 数字编码(M49),需要个映射表
  // 但简化:我们直接用 country properties.name 匹配(英文国名),
  // 跟 nodes 数无直接关系 — hover 时只显示该国 name 即可,具体节点
  // 数走 region(emoji flag)不变。
  void nodesByCountry

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        background: 'var(--bg-1)',
        border: '1px solid var(--edge-mid)',
        boxShadow: 'inset 0 1px 0 var(--edge-bright), inset 0 -1px 0 var(--edge-deep)',
        overflow: 'hidden',
      }}
    >
      {/* 顶部 HUD bar */}
      <div
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: isMobile ? 24 : 28,
          padding: isMobile ? '0 8px' : '0 12px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          background: 'linear-gradient(to bottom, var(--bg-2), transparent)',
          borderBottom: '1px solid var(--edge-engrave)',
          pointerEvents: 'none',
          zIndex: 2,
          fontFamily: 'var(--font-mono)',
          fontSize: isMobile ? 9 : 10,
          letterSpacing: isMobile ? '0.1em' : '0.16em',
          textTransform: 'uppercase',
          color: 'var(--fg-2)',
          whiteSpace: 'nowrap',
        }}
      >
        <span>
          <span style={{ color: 'var(--accent-bright)' }}>● </span>
          {isMobile ? 'GLOBAL FLEET' : 'GEO TRACKING · GLOBAL FLEET'}
        </span>
        <span style={{ display: 'flex', gap: isMobile ? 8 : 16 }}>
          {isMobile ? (
            <>
              <span>{zoom.toFixed(1)}×</span>
              <span style={{ color: 'var(--accent-bright)' }}>
                {plotted.length}/{nodes.length}
              </span>
            </>
          ) : (
            <>
              <span>ZOOM · {zoom.toFixed(2)}×</span>
              <span>PROJECTION · NATURAL EARTH</span>
              <span style={{ color: 'var(--accent-bright)' }}>
                NODES · {plotted.length}/{nodes.length}
              </span>
            </>
          )}
        </span>
      </div>

      {/* 角落 crosshair */}
      <CornerMark pos="tl" />
      <CornerMark pos="tr" />
      <CornerMark pos="bl" />
      <CornerMark pos="br" />

      <div style={{ position: 'relative' }}>
        <svg
          ref={svgRef}
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="xMidYMid meet"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onPointerLeave={() => {
            setPointerLonLat(null)
            setHoverUuid(null)
            setHoverCountry(null)
          }}
          onClick={() => {
            if (!dragMovedRef.current) setSelectedUuid(null)
          }}
          onWheel={onWheel}
          onDoubleClick={reset}
          style={{
            display: 'block',
            width: '100%',
            height: 'auto',
            cursor: isDragging ? 'grabbing' : zoom > 1 || !isMobile ? 'grab' : 'default',
            touchAction: isMobile ? (zoom > 1 ? 'none' : 'pan-y') : 'none',
          }}
        >
          {/* 渐变定义 */}
          <defs>
            <radialGradient id="oceanBg" cx="50%" cy="50%" r="70%">
              <stop offset="0%" stopColor="var(--bg-2)" />
              <stop offset="100%" stopColor="var(--bg-0)" />
            </radialGradient>
            <radialGradient id="nodeGlow" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="var(--accent-bright)" stopOpacity="0.7" />
              <stop offset="100%" stopColor="var(--accent-bright)" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="onlineGlow" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="var(--signal-good)" stopOpacity="0.55" />
              <stop offset="100%" stopColor="var(--signal-good)" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="offlineGlow" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="var(--signal-bad)" stopOpacity="0.5" />
              <stop offset="100%" stopColor="var(--signal-bad)" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="scanLine" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="var(--accent-bright)" stopOpacity="0" />
              <stop offset="50%" stopColor="var(--accent-bright)" stopOpacity="0.6" />
              <stop offset="100%" stopColor="var(--accent-bright)" stopOpacity="0" />
            </linearGradient>
          </defs>

          {/* 海洋底 */}
          <rect width={width} height={height} fill="url(#oceanBg)" />

          {/* 内部缩放 / 平移分组 */}
          <g transform={`translate(${pan.x},${pan.y}) scale(${zoom})`}>
            {/* 经纬网格 */}
            <path
              d={graticulePath}
              fill="none"
              stroke="var(--map-graticule, var(--grid-line-strong))"
              strokeWidth={0.5 / zoom}
              strokeDasharray={`${1 / zoom} ${2 / zoom}`}
            />

            {/* 国家 */}
            <g>
              {countryPaths.map((c) => (
                <path
                  key={String(c.id)}
                  d={c.d}
                  fill={
                    hoverCountry === c.name
                      ? 'var(--map-land-hover, var(--bg-4))'
                      : 'var(--map-land, var(--bg-3))'
                  }
                  stroke="var(--map-border, var(--edge-bright))"
                  strokeWidth={0.7 / zoom}
                  onMouseEnter={() => setHoverCountry(c.name)}
                  onMouseLeave={() => setHoverCountry(null)}
                  style={{ transition: 'fill 0.12s ease' }}
                />
              ))}
            </g>

            {/* 节点离线点位 — 先画(在线在上层) */}
            {plotted
              .filter((p) => !p.online)
              .map((p) => (
                <g
                  key={`off-${p.uuid}`}
                  transform={`translate(${p.x},${p.y})`}
                  onClick={(e) => toggleSelectNode(p.uuid, e)}
                  style={{ cursor: 'pointer' }}
                >
                  <circle r={(isMobile ? 14 : 8) / zoom} fill="transparent" />
                  <circle r={(isMobile ? 8 : 6) / zoom} fill="url(#offlineGlow)" />
                  <circle
                    r={(isMobile ? 3.2 : 2) / zoom}
                    fill="var(--signal-bad)"
                    stroke={selectedUuid === p.uuid ? 'var(--accent-bright)' : 'var(--bg-0)'}
                    strokeWidth={(selectedUuid === p.uuid ? 1.2 : 0.5) / zoom}
                    onMouseEnter={() => setHoverUuid(p.uuid)}
                    onMouseLeave={() => setHoverUuid(null)}
                  />
                </g>
              ))}

            {/* 节点在线点位 */}
            {plotted
              .filter((p) => p.online && p.uuid !== activeUuid)
              .map((p) => (
                <g
                  key={`on-${p.uuid}`}
                  transform={`translate(${p.x},${p.y})`}
                  onClick={(e) => toggleSelectNode(p.uuid, e)}
                  style={{ cursor: 'pointer' }}
                >
                  <circle r={(isMobile ? 14 : 8) / zoom} fill="transparent" />
                  <circle r={(isMobile ? 9 : 7) / zoom} fill="url(#onlineGlow)" />
                  <circle
                    r={(isMobile ? 3.8 : 2.4) / zoom}
                    fill="var(--signal-good)"
                    stroke={selectedUuid === p.uuid ? 'var(--accent-bright)' : 'var(--bg-0)'}
                    strokeWidth={(selectedUuid === p.uuid ? 1.2 : 0.5) / zoom}
                    onMouseEnter={() => setHoverUuid(p.uuid)}
                    onMouseLeave={() => setHoverUuid(null)}
                  />
                </g>
              ))}

            {/* ACTIVE PROBE 当前节点 — 大尺寸 cyan + 持续脉冲 */}
            {active && (
              <g
                transform={`translate(${active.x},${active.y})`}
                onClick={(e) => toggleSelectNode(active.uuid, e)}
                style={{ cursor: 'pointer' }}
              >
                <circle r={(isMobile ? 16 : 10) / zoom} fill="transparent" />
                <circle r={12 / zoom} fill="url(#nodeGlow)" />
                <circle
                  r={4 / zoom}
                  fill="none"
                  stroke="var(--accent-bright)"
                  strokeWidth={1 / zoom}
                  opacity={0.9}
                >
                  <animate
                    attributeName="r"
                    values={`${4 / zoom};${14 / zoom};${4 / zoom}`}
                    dur="2.4s"
                    repeatCount="indefinite"
                  />
                  <animate
                    attributeName="opacity"
                    values="0.9;0;0.9"
                    dur="2.4s"
                    repeatCount="indefinite"
                  />
                </circle>
                <circle
                  r={(isMobile ? 4.5 : 3) / zoom}
                  fill="var(--accent-bright)"
                  stroke={selectedUuid === active.uuid ? 'var(--fg-0)' : 'var(--bg-0)'}
                  strokeWidth={(selectedUuid === active.uuid ? 1.2 : 0.6) / zoom}
                  onMouseEnter={() => setHoverUuid(active.uuid)}
                  onMouseLeave={() => setHoverUuid(null)}
                />
              </g>
            )}
          </g>

          {/* Boot 扫描线 — 一次性 */}
          {!bootDone && (
            <g style={{ pointerEvents: 'none' }}>
              <rect x={0} y={0} width={4} height={height} fill="url(#scanLine)" opacity={0.85}>
                <animate
                  attributeName="x"
                  from={0}
                  to={width - 4}
                  dur="1.2s"
                  fill="freeze"
                />
              </rect>
            </g>
          )}
        </svg>

        {/* 桌面端节点 hover/选中 tooltip */}
        {desktopTooltip && (() => {
          const leftPct = ((desktopTooltip.x * zoom + pan.x) / width) * 100
          const topPct = ((desktopTooltip.y * zoom + pan.y) / height) * 100
          const flipLeft = leftPct > 65
          return (
            <div
              style={{
                position: 'absolute',
                left: `${leftPct}%`,
                top: `${topPct}%`,
                transform: flipLeft ? 'translate(calc(-100% - 12px), -50%)' : 'translate(12px, -50%)',
                background: 'var(--bg-1)',
                border: '1px solid var(--edge-mid)',
                boxShadow: '0 4px 12px rgba(0,0,0,0.4), inset 0 1px 0 var(--edge-bright)',
                padding: '8px 10px',
                minWidth: 180,
                pointerEvents: 'none',
                zIndex: 3,
                fontFamily: 'var(--font-mono)',
                fontSize: 11,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  marginBottom: 4,
                  color: desktopTooltip.uuid === activeUuid ? 'var(--accent-bright)' : 'var(--fg-0)',
                }}
              >
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: desktopTooltip.online
                      ? 'var(--signal-good)'
                      : 'var(--signal-bad)',
                  }}
                />
                <span style={{ fontSize: 12, fontWeight: 600 }}>{desktopTooltip.name}</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, color: 'var(--fg-2)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                  <span style={{ color: 'var(--fg-3)' }}>REGION</span>
                  <span>
                    {desktopTooltip.region ?? '—'} · {regionToISO(desktopTooltip.region) ?? '—'}
                  </span>
                </div>
                {desktopTooltip.city && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                    <span style={{ color: 'var(--fg-3)' }}>CITY</span>
                    <span>{desktopTooltip.city}</span>
                  </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                  <span style={{ color: 'var(--fg-3)' }}>LAT/LON</span>
                  <span>
                    {desktopTooltip.lat.toFixed(2)}, {desktopTooltip.lon.toFixed(2)}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                  <span style={{ color: 'var(--fg-3)' }}>STATUS</span>
                  <span
                    style={{
                      color: desktopTooltip.online ? 'var(--signal-good)' : 'var(--signal-bad)',
                    }}
                  >
                    {desktopTooltip.online ? 'ONLINE' : 'OFFLINE'}
                  </span>
                </div>
              </div>
              {desktopTooltip.uuid === activeUuid && (
                <div
                  style={{
                    marginTop: 6,
                    paddingTop: 6,
                    borderTop: '1px solid var(--edge-engrave)',
                    fontSize: 9,
                    color: 'var(--accent-bright)',
                    letterSpacing: '0.18em',
                  }}
                >
                  ACTIVE PROBE
                </div>
              )}
            </div>
          )
        })()}

        {/* 国家 hover 上方提示 */}
        {hoverCountry && !desktopTooltip && (
          <div
            style={{
              position: 'absolute',
              left: 12,
              bottom: 36,
              background: 'var(--bg-1)',
              border: '1px solid var(--edge-mid)',
              padding: '4px 10px',
              fontFamily: 'var(--font-mono)',
              fontSize: 10,
              letterSpacing: '0.14em',
              color: 'var(--fg-1)',
              pointerEvents: 'none',
              zIndex: 2,
            }}
          >
            {hoverCountry.toUpperCase()}
          </div>
        )}

        {/* 左下角:鼠标坐标 readout 或 移动端操作提示 */}
        {pointerLonLat && !isMobile ? (
          <div
            style={{
              position: 'absolute',
              left: 12,
              bottom: 12,
              fontFamily: 'var(--font-mono)',
              fontSize: 10,
              letterSpacing: '0.14em',
              color: 'var(--fg-3)',
              pointerEvents: 'none',
              zIndex: 2,
            }}
          >
            <Etch>POINTER · LON {pointerLonLat[0].toFixed(2)} · LAT {pointerLonLat[1].toFixed(2)}</Etch>
          </div>
        ) : isMobile && !selected ? (
          <div
            style={{
              position: 'absolute',
              left: 8,
              bottom: 8,
              fontFamily: 'var(--font-mono)',
              fontSize: 8.5,
              letterSpacing: '0.1em',
              color: 'var(--fg-3)',
              pointerEvents: 'none',
              zIndex: 2,
            }}
          >
            TAP NODE · PINCH ZOOM
          </div>
        ) : null}

        {/* 右下角:缩放控件 */}
        <div
          style={{
            position: 'absolute',
            right: isMobile ? 8 : 12,
            bottom: isMobile ? 8 : 12,
            display: 'flex',
            flexDirection: 'column',
            gap: isMobile ? 3 : 4,
            zIndex: 2,
          }}
        >
          <ZoomBtn label="+" size={isMobile ? 26 : 30} onClick={() => zoomTo(zoom * 1.4)} />
          <ZoomBtn label="−" size={isMobile ? 26 : 30} onClick={() => zoomTo(zoom / 1.4)} />
          <ZoomBtn
            label="↺"
            size={isMobile ? 26 : 30}
            onClick={reset}
            title="reset (or double-click map)"
          />
        </div>
      </div>

      {/* 移动端底部停靠节点详情条 */}
      {isMobile && selected && (
        <div
          data-testid="mobile-map-node-info"
          style={{
            background: 'var(--bg-2)',
            borderTop: '1px solid var(--edge-mid)',
            padding: '10px 12px',
            fontFamily: 'var(--font-mono)',
            fontSize: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  flexShrink: 0,
                  background: selected.online ? 'var(--signal-good)' : 'var(--signal-bad)',
                }}
              />
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  color: selected.uuid === activeUuid ? 'var(--accent-bright)' : 'var(--fg-0)',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {selected.name}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setSelectedUuid(null)}
              aria-label="Close node info"
              style={{
                width: 22,
                height: 22,
                padding: 0,
                background: 'var(--bg-inset)',
                border: '1px solid var(--edge-engrave)',
                borderRadius: 3,
                color: 'var(--fg-2)',
                cursor: 'pointer',
                fontSize: 14,
                lineHeight: 1,
                flexShrink: 0,
              }}
            >
              ×
            </button>
          </div>
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '4px 12px',
              color: 'var(--fg-2)',
              letterSpacing: '0.06em',
            }}
          >
            <span>
              {selected.region ?? '—'} · {regionToISO(selected.region) ?? '—'}
            </span>
            {selected.city && <span>CITY · {selected.city}</span>}
            <span>
              {selected.lat.toFixed(2)}, {selected.lon.toFixed(2)}
            </span>
            <span
              style={{
                color: selected.online ? 'var(--signal-good)' : 'var(--signal-bad)',
                fontWeight: 600,
              }}
            >
              {selected.online ? 'ONLINE' : 'OFFLINE'}
            </span>
          </div>
        </div>
      )}
    </div>
  )
}

// ---- 装饰元件 ----

function CornerMark({ pos }: { pos: 'tl' | 'tr' | 'bl' | 'br' }) {
  const isTop = pos === 'tl' || pos === 'tr'
  const isLeft = pos === 'tl' || pos === 'bl'
  return (
    <div
      style={{
        position: 'absolute',
        [isTop ? 'top' : 'bottom']: 4,
        [isLeft ? 'left' : 'right']: 4,
        width: 14,
        height: 14,
        zIndex: 1,
        pointerEvents: 'none',
      }}
    >
      <svg viewBox="0 0 14 14" width="14" height="14">
        <path
          d={
            pos === 'tl'
              ? 'M 0 6 L 0 0 L 6 0'
              : pos === 'tr'
                ? 'M 8 0 L 14 0 L 14 6'
                : pos === 'bl'
                  ? 'M 0 8 L 0 14 L 6 14'
                  : 'M 8 14 L 14 14 L 14 8'
          }
          stroke="var(--accent-bright)"
          strokeWidth="1.2"
          fill="none"
          opacity="0.7"
        />
      </svg>
    </div>
  )
}

function ZoomBtn({
  label,
  onClick,
  title,
  size = 30,
}: {
  label: string
  onClick: () => void
  title?: string
  size?: number
}) {
  return (
    <button
      onClick={onClick}
      title={title}
      style={{
        width: size,
        height: size,
        background: 'var(--bg-2)',
        border: '1px solid var(--edge-mid)',
        boxShadow: 'inset 0 1px 0 var(--edge-bright), inset 0 -1px 0 var(--edge-deep)',
        color: 'var(--fg-1)',
        fontFamily: 'var(--font-mono)',
        fontSize: size < 28 ? 13 : 14,
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 0,
      }}
    >
      {label}
    </button>
  )
}

export const WorldMapPro = memo(WorldMapPro_)
