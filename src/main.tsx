// 点选与星号回读的放映台界面。
// 保留 240×120 原生画布（页面 2 倍放大），点选坐标按零基原生像素换算。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  height,
  paint,
  width,
  type Star,
} from './geometry';
import {
  ClickEngine,
  JUDGMENT_BUDGET,
  loadStars,
  poseKey,
  type ClickRecord,
  type EngineSnapshot,
} from './strategy';
import './style.css';

const BEARINGS = [0, 354, 120, 12];
const VERSIONS = ['A', 'B'] as const;
type Version = (typeof VERSIONS)[number];

// 题面 `.env` 设 VITE_SKY_CASE=1 即选用四列压缩版星表；未设置时用完整版。
// 两者内容一致，仅编码不同（压缩版省带宽）。
const FROZEN = Number(import.meta.env.VITE_SKY_CASE || 0) !== 0;

const engine = new ClickEngine();

function App() {
  const [version, setVersion] = useState<Version>('A');
  const [centre, setCentre] = useState(0);
  const [flip, setFlip] = useState(false);
  const [stars, setStars] = useState<Star[]>([]);
  const [loadError, setLoadError] = useState('');
  const [readyKey, setReadyKey] = useState('');
  const [snap, setSnap] = useState<EngineSnapshot>(() => engine.getSnapshot());
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const key = poseKey(version, centre, flip);

  // 载入当前星表版本（A / B 各自一份）。
  useEffect(() => {
    let live = true;
    setLoadError('');
    loadStars(version, FROZEN)
      .then((rows) => {
        if (live) setStars(rows);
      })
      .catch(() => {
        if (live) setLoadError('合成星表无法读取');
      });
    return () => {
      live = false;
    };
  }, [version]);

  // 姿态变化后重绘；星表就绪后才认为“出画”完成。每次重绘都是新的呈现。
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || stars.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dots = engine.present(version, centre, flip, stars);
    paint(ctx, dots);
    setReadyKey(key);
  }, [stars, centre, flip, key, version]);

  const starsKey = useMemo(
    () => stars.map((star) => star.id).length,
    [stars],
  );

  const handleClick = useCallback(
    (event: React.MouseEvent<HTMLCanvasElement>) => {
      if (readyKey !== key || stars.length === 0) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      const x = Math.floor(((event.clientX - bounds.left) * width) / bounds.width);
      const y = Math.floor(((event.clientY - bounds.top) * height) / bounds.height);
      if (x < 0 || x >= width || y < 0 || y >= height) return;
      engine.click(x, y);
      setSnap(engine.getSnapshot());
    },
    [readyKey, key, stars],
  );

  const reset = () => {
    engine.reset();
    setSnap(engine.getSnapshot());
  };

  const selected = snap.selected;
  const ready = readyKey === key && starsKey > 0;

  return (
    <main data-ready={ready ? key : ''} data-stars={starsKey}>
      <h1>密集星点命中 · 点选与星号回读</h1>

      <nav aria-label="星图姿态">
        <label>
          星表
          <select
            id="edition"
            value={version}
            onChange={(event) => setVersion(event.target.value as Version)}
          >
            {VERSIONS.map((value) => (
              <option key={value} value={value}>
                {value} 版
              </option>
            ))}
          </select>
        </label>
        <label>
          朝向
          <select
            id="centre"
            value={centre}
            onChange={(event) => setCentre(Number(event.target.value))}
          >
            {BEARINGS.map((value) => (
              <option key={value} value={value}>
                {value} 度
              </option>
            ))}
          </select>
        </label>
        <label>
          <input
            id="flip"
            type="checkbox"
            checked={flip}
            onChange={(event) => setFlip(event.target.checked)}
          />
          倒装投影
        </label>
        <button id="reset" type="button" onClick={reset}>
          重置记录
        </button>
      </nav>

      <p className="status" id="status" role="status">
        当前：
        <output id="shown">{`${version} 版 / ${centre} 度 / ${flip ? '倒装' : '正装'}`}</output>
        ｜选中：
        <output id="selected" data-star={selected}>
          {selected ? `S${selected}` : '未选中'}
        </output>
        ｜累计逐星判定：
        <output id="cumulative">{snap.cumulative}</output>
        / {JUDGMENT_BUDGET}
        ｜预算：
        <output id="budget-ok" data-ok={snap.budgetOk}>
          {snap.budgetOk ? '达标' : '超限'}
        </output>
        {loadError ? `｜${loadError}` : ready ? '' : '｜等待星图'}
      </p>

      <div className="chart">
        <canvas
          id="sky"
          aria-label="放映星图"
          ref={canvasRef}
          width={width}
          height={height}
          onClick={handleClick}
        />
      </div>

      <section>
        <h2>逐次点选记录</h2>
        <table id="click-table">
          <thead>
            <tr>
              <th>#</th>
              <th>姿态</th>
              <th>坐标</th>
              <th>首/续</th>
              <th>准备记录</th>
              <th>准备等待ms</th>
              <th>判定条数</th>
              <th>候选星号</th>
              <th>回读星号</th>
              <th>点选等待ms</th>
              <th>累计判定</th>
            </tr>
          </thead>
          <tbody>
            {snap.records.length === 0 ? (
              <tr>
                <td colSpan={11}>尚未点选</td>
              </tr>
            ) : (
              snap.records.map((record: ClickRecord) => (
                <tr key={record.seq} id={`click-row-${record.seq}`}>
                  <td>{record.seq}</td>
                  <td>{`${record.version}@${record.centre}${record.flip ? '倒' : '正'}`}</td>
                  <td>{`(${record.x},${record.y})`}</td>
                  <td>{record.firstInPose ? '首次' : '继续'}</td>
                  <td>{record.firstInPose ? record.prepRecords : '—'}</td>
                  <td>{record.firstInPose ? record.prepMs.toFixed(2) : '—'}</td>
                  <td>{record.judgments}</td>
                  <td className="cands">{record.candidateIds.join(',') || '—'}</td>
                  <td data-star={record.starId}>
                    {record.starId ? `S${record.starId}` : '未选中'}
                  </td>
                  <td>{record.waitMs.toFixed(2)}</td>
                  <td>{record.cumulative}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>

      <section>
        <h2>姿态准备与等待汇总</h2>
        <table id="pose-table">
          <thead>
            <tr>
              <th>姿态</th>
              <th>出画次数</th>
              <th>准备记录</th>
              <th>首次点选等待ms</th>
              <th>继续平均等待ms</th>
              <th>点选次数</th>
              <th>判定合计</th>
            </tr>
          </thead>
          <tbody>
            {snap.poses.length === 0 ? (
              <tr>
                <td colSpan={7}>尚未点选</td>
              </tr>
            ) : (
              snap.poses.map((pose) => (
                <tr key={pose.key} id={`pose-row-${pose.key}`}>
                  <td>{pose.label}</td>
                  <td>{pose.presentations}</td>
                  <td>{pose.prepRecords}</td>
                  <td>{pose.firstWaitMs.toFixed(3)}</td>
                  <td>{pose.continueWaitMs.toFixed(3)}</td>
                  <td>{pose.clicks}</td>
                  <td>{pose.judgments}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
