import { useRef, useState } from 'react';
import { Modal } from 'antd';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowUpRight, BookOpen, Check, ChevronRight, Expand, ZoomIn, ZoomOut } from 'lucide-react';
import { buildGroups, type NavItem } from '@/layouts/components/navMenu';
import { useAuthStore } from '@/stores/authStore';
import { useDashboardContext } from '@/hooks/useDashboardContext';
import { usePageScroll } from '@/hooks/usePageScroll';
import { tasks, type GuideStep, type GuideTask } from './tasks';
import { referenceSections } from './reference';
import './guide.css';

const photos = import.meta.glob<string>('./images/*.webp', { eager: true, import: 'default' });

function StepPicture({ step, original, lazy }: { step: GuideStep; original?: boolean; lazy?: boolean }) {
  const mobile = photos[`./images/${step.image}-mobile.webp`];
  return (
    <picture>
      {mobile && <source media="(max-width: 767px)" srcSet={mobile} />}
      <img src={photos[`./images/${step.image}.webp`]} alt={step.action}
        loading={lazy ? 'lazy' : 'eager'} className={original ? 'is-original' : undefined} />
    </picture>
  );
}

function PictureDialog({ step, close }: { step: GuideStep; close: () => void }) {
  const [open, setOpen] = useState(true);
  const [original, setOriginal] = useState(false);
  return (
    <Modal open={open} onCancel={() => setOpen(false)} afterClose={close} title={step.title}
      className="guide-dialog" width={1080} footer={null} closable={{ 'aria-label': '关闭配图' }}
      styles={{ close: { minWidth: 40, minHeight: 40 } }}>
      <button type="button" className="guide-zoom" onClick={() => setOriginal(!original)} aria-pressed={original}>
        {original ? <ZoomOut size={17} /> : <ZoomIn size={17} />}
        {original ? '适应屏幕' : '查看原图'}
      </button>
      <div className="guide-dialog-scroll" tabIndex={0} role="region" aria-label="配图查看区域">
        <StepPicture step={step} original={original} />
      </div>
      <p>{step.action}</p>
    </Modal>
  );
}

function Reference({ id }: { id: string }) {
  const section = referenceSections.find(item => item.id === id);
  if (!section) return null;
  return (
    <details className="guide-reference">
      <summary>{section.title}</summary>
      {section.intro && <p>{section.intro}</p>}
      {section.steps?.map(step => <div key={step.title}><h4>{step.title}</h4><p>{step.desc}</p></div>)}
      {section.bullets && <ul>{section.bullets.map(text => <li key={text}>{text}</li>)}</ul>}
      {section.tips?.map(text => <p key={text}>{text}</p>)}
    </details>
  );
}

function TaskArticle({ active, navItems }: { active: GuideTask; navItems: NavItem[] }) {
  const entry = navItems.find(item => item.path === active.entry);
  const [preview, setPreview] = useState<GuideStep | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <article className="guide-article" aria-labelledby="guide-task-title">
      <header className="guide-intro">
        <div className="guide-title-line">
          <h2 id="guide-task-title">{active.title}</h2>
          {entry && <Link to={entry.path}>打开{entry.name}<ArrowUpRight aria-hidden="true" size={15} /></Link>}
        </div>
        <p className="guide-role">适用角色<span>{active.role}</span></p>
        <p className="guide-before"><strong>开始前</strong>{active.before}</p>
      </header>
      <ol className="guide-steps">
        {active.steps.map((step, index) => (
          <li key={step.image}>
            <div className="guide-instruction">
              <h3><span className="guide-number" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>{step.title}</h3>
              <p>{step.action}</p>
              <p className="guide-result"><Check size={16} aria-hidden="true" /><span><strong>完成标志</strong> {step.result}</span></p>
              {step.hint && <p className="guide-hint">{step.hint}</p>}
            </div>
            <button type="button" className={'guide-photo' + (active.id === 'maintainer' ? ' guide-phone-photo' : '')}
              onClick={event => { opener.current = event.currentTarget; setPreview(step); }} aria-label={`放大第 ${index + 1} 步配图：${step.title}`}>
              <StepPicture step={step} lazy={index > 0} />
              <span aria-hidden="true"><Expand size={13} />放大</span>
            </button>
          </li>
        ))}
      </ol>
      <aside className="guide-more" aria-label="详细说明">
        <h3>详细说明</h3>
        {[...active.references, 'faq'].map(id => <Reference key={id} id={id} />)}
        <details className="guide-reference">
          <summary>功能入口</summary>
          <div className="guide-links">{navItems.filter(item => item.path !== '/guide').map(item =>
            <Link key={item.path} to={item.path} target={item.newTab ? '_blank' : undefined} rel={item.newTab ? 'noopener noreferrer' : undefined}>{item.name}<ChevronRight size={13} aria-hidden="true" /></Link>)}</div>
        </details>
      </aside>
      {preview && <PictureDialog step={preview} close={() => {
        setPreview(null);
        opener.current?.focus({ preventScroll: true });
      }} />}
    </article>
  );
}

export default function Guide() {
  const [params, setParams] = useSearchParams();
  const maintainer = useDashboardContext()?.layout_mode === 'maintainer';
  const menus = useAuthStore(state => state.menus);
  const taskId = params.get('task') || (maintainer ? 'maintainer' : 'release');
  const active = tasks.find(task => task.id === taskId) ?? tasks[0];
  const navItems = buildGroups(menus, undefined, maintainer).flatMap(group => group.items);
  const scroll = usePageScroll();

  function chooseTask(id: string) {
    setParams({ task: id });
    scroll.scrollTo(0);
  }

  return (
    <div className="guide">
      <header className="guide-heading">
        <BookOpen aria-hidden="true" size={26} strokeWidth={1.6} />
        <h1>使用说明</h1>
      </header>
      <div className="guide-layout">
        <nav className="guide-directory" aria-label="操作任务">
          <h2>任务目录</h2>
          {tasks.map(({ id, title, icon: Icon }) => (
            <Link key={id} to={{ search: `?task=${id}` }} onClick={() => scroll.scrollTo(0)}
              aria-current={id === active.id ? 'page' : undefined}>
              <Icon aria-hidden="true" size={16} />{title}
            </Link>
          ))}
        </nav>
        <label className="guide-picker">
          <span>任务目录</span>
          <select value={active.id} onChange={event => chooseTask(event.target.value)}>
            {tasks.map(task => <option key={task.id} value={task.id}>{task.title}</option>)}
          </select>
        </label>
        <TaskArticle key={active.id} active={active} navItems={navItems} />
      </div>
    </div>
  );
}
