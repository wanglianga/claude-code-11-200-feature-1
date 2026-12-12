import { useMemo, useRef, useSyncExternalStore } from 'react';
import {
  JUDGMENT_BUDGET,
  PlanetariumController,
  type Edition,
} from './projection';
import { buildWalkthrough } from './walkthrough';
import { SCREEN_HEIGHT, SCREEN_WIDTH } from './geometry';
import './style.css';

const BEARINGS = [350, 352, 354, 356, 358, 0, 2, 4, 6, 8, 10, 12, 120];

const controller = new PlanetariumController();
const steps = buildWalkthrough();

export default function App() {
  const snapshot = useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.getSnapshot(),
  );
  const leftRef = useRef<HTMLCanvasElement>(null);
  const rightRef = useRef<HTMLCanvasElement>(null);
  const runningRef = useRef(false);

  const stepIndex = useMemo(
    () =>
      snapshot.frames.length >= steps.length
        ? steps.length
        : snapshot.frames.length,
    [snapshot.frames.length],
  );

  const bindCanvases = (canvas: HTMLCanvasElement | null) => {
    if (canvas && leftRef.current && rightRef.current) {
      controller.bind(leftRef.current, rightRef.current);
    }
  };

  const stepOnce = async () => {
    if (runningRef.current || stepIndex >= steps.length) return;
    runningRef.current = true;
    try {
      const next = steps[stepIndex];
      await controller.show(next.edition, next.centre);
    } finally {
      runningRef.current = false;
    }
  };

  const runAll = async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      while (controller.getSnapshot().frames.length < steps.length) {
        const next = steps[controller.getSnapshot().frames.length];
        // show 内部串行排队，并等待两块幕布实际出画后才继续下一帧
        await controller.show(next.edition, next.centre);
      }
    } finally {
      runningRef.current = false;
    }
  };

  const reset = () => {
    controller.resetWalkthrough();
  };

  const manualShow = (edition: Edition, centre: number) => {
    void controller.show(edition, centre);
  };

  const finished = snapshot.frames.length === steps.length;

  return (
    <main>
      <h1>双幕星图放映台</h1>

      <nav>
        <label>
          星表
          <select
            id="edition"
            value={snapshot.edition}
            onChange={(event) =>
              manualShow(event.target.value as Edition, snapshot.centre)
            }
          >
            <option value="A">A 版</option>
            <option value="B">B 版</option>
          </select>
        </label>
        <label>
          接缝朝向
          <select
            id="centre"
            value={snapshot.centre}
            onChange={(event) =>
              manualShow(snapshot.edition, Number(event.target.value))
            }
          >
            {BEARINGS.map((value) => (
              <option key={value} value={value}>
                {value} 度
              </option>
            ))}
          </select>
        </label>
        <button id="next" type="button" onClick={() => void stepOnce()}>
          下一帧
        </button>
        <button id="auto" type="button" onClick={() => void runAll()}>
          自动走查
        </button>
        <button id="reset" type="button" onClick={reset}>
          重置计数
        </button>
      </nav>

      <p className="status" id="status">
        当前：<output id="shown">{`${snapshot.edition} 版 / ${snapshot.centre} 度`}</output>
        ｜累计投影判断：
        <output id="cumulative">{snapshot.cumulativeJudgments}</output>
        / {JUDGMENT_BUDGET}
        ｜预算：
        <output id="budget-ok" data-ok={snapshot.budgetOk}>
          {snapshot.budgetOk ? '达标' : '超限'}
        </output>
        ｜进度：
        <output id="progress">{`${snapshot.frames.length}/${steps.length}`}</output>
        <span id="done" data-finished={finished}>
          {finished ? '走查完成' : ''}
        </span>
      </p>

      <div className="screens">
        <canvas
          id="left-screen"
          ref={(canvas) => {
            leftRef.current = canvas;
            bindCanvases(canvas);
          }}
          width={SCREEN_WIDTH}
          height={SCREEN_HEIGHT}
        />
        <canvas
          id="right-screen"
          ref={(canvas) => {
            rightRef.current = canvas;
            bindCanvases(canvas);
          }}
          width={SCREEN_WIDTH}
          height={SCREEN_HEIGHT}
        />
      </div>

      <section>
        <h2>首次出画前的星表组织量</h2>
        <table id="organize-table">
          <thead>
            <tr>
              <th>星表</th>
              <th>组织记录量</th>
              <th>组织等待 (ms)</th>
            </tr>
          </thead>
          <tbody>
            {snapshot.organize.length === 0 ? (
              <tr>
                <td colSpan={3}>尚未组织</td>
              </tr>
            ) : (
              snapshot.organize.map((item) => (
                <tr key={item.edition}>
                  <td>{item.edition} 版</td>
                  <td>{item.records}</td>
                  <td>{item.elapsedMs.toFixed(2)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>

      <section>
        <h2>逐帧出画记录</h2>
        <table id="frame-table">
          <thead>
            <tr>
              <th>#</th>
              <th>星表</th>
              <th>朝向</th>
              <th>标记</th>
              <th>左幕判断/落笔/等待ms</th>
              <th>右幕判断/落笔/等待ms</th>
              <th>帧判断</th>
              <th>累计</th>
              <th>跨接缝星</th>
              <th>整帧等待ms</th>
            </tr>
          </thead>
          <tbody>
            {snapshot.frames.map((frame, index) => (
              <tr key={frame.seq} id={`frame-row-${index}`}>
                <td>{frame.seq}</td>
                <td>{frame.edition}</td>
                <td>{frame.centre}</td>
                <td>
                  {[
                    steps[index]?.farJump ? '远跳' : '',
                    steps[index]?.editionSwitch ? '切版' : '',
                  ]
                    .filter(Boolean)
                    .join(' ') || '—'}
                </td>
                <td>{`${frame.left.judgments}/${frame.left.drawn}/${frame.left.waitMs.toFixed(2)}`}</td>
                <td>{`${frame.right.judgments}/${frame.right.drawn}/${frame.right.waitMs.toFixed(2)}`}</td>
                <td>{frame.frameJudgments}</td>
                <td>{frame.cumulativeJudgments}</td>
                <td className="seam">{frame.seamIds.join(', ') || '—'}</td>
                <td>{frame.totalWaitMs.toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </main>
  );
}
