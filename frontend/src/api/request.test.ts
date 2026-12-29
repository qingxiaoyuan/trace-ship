import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios, { AxiosError } from 'axios';
import { dashboardApi } from './dashboard';
import request, { registerErrorNotifier } from './request';

const originalAdapter = request.defaults.adapter;

const notify = vi.fn();

beforeEach(() => {
  localStorage.clear();
  notify.mockClear();
  registerErrorNotifier(notify);
});

afterEach(() => {
  request.defaults.adapter = originalAdapter;
  registerErrorNotifier(() => {});
  vi.restoreAllMocks();
});

describe('请求取消与网络错误提示', () => {
  it('权限查询被取消时保留取消结果且不提示网络异常', async () => {
    const controller = new AbortController();
    controller.abort();

    const error = await dashboardApi.getContext(controller.signal).catch((reason: unknown) => reason);

    expect(axios.isCancel(error)).toBe(true);
    expect(notify).not.toHaveBeenCalled();
  });

  it('真实网络故障仍展示全局错误提示', async () => {
    request.defaults.adapter = async (config) => {
      throw new AxiosError('Network Error', 'ERR_NETWORK', config);
    };

    await expect(dashboardApi.getContext()).rejects.toMatchObject({
      friendlyMessage: '网络异常，请检查网络连接',
    });
    expect(notify).toHaveBeenCalledWith('网络异常，请检查网络连接');
  });
});

describe('后端校验错误提示', () => {
  function rejectWith(status: number, data: unknown) {
    request.defaults.adapter = async (config) => {
      throw new AxiosError('请求失败', undefined, config, undefined, {
        config, status, data, headers: {}, statusText: '',
      });
    };
  }

  it('全局提示和页面错误均展示嵌套字段及非字段错误，保留原始数据', async () => {
    const data = {
      name: ['名称已存在', '不能使用该名称'],
      credential: ['凭证类型不匹配'],
      nodes: [{}, { approver: ['请选择审批人'] }],
      non_field_errors: ['请调整流程'],
    };
    rejectWith(400, { code: 40000, message: '参数错误', data });
    const text = '名称：名称已存在；名称：不能使用该名称；凭证：凭证类型不匹配；审批节点第2项的审批人：请选择审批人；请调整流程';
    await expect(request.post('/workflow/')).rejects.toMatchObject({
      message: text, friendlyMessage: text, data, code: 40000, status: 400,
    });
    expect(notify).toHaveBeenCalledWith(text);
  });

  it('保留中文字段，未知字段只展示原因，关联字段使用中文名称', async () => {
    rejectWith(400, { code: 40000, message: '参数错误', data: {
      项目编号: ['编号重复'],
      unknown_field: ['请补充资料'],
      credential_id: ['请选择凭证'],
      'nodes[0].approver': ['用户已停用'],
    } });
    await expect(request.post('/projects/')).rejects.toMatchObject({
      message: '项目编号：编号重复；请补充资料；凭证：请选择凭证；审批节点第1项的审批人：用户已停用',
    });
  });

  it('区分构建目录和产物目录，并合并序列化器重复嵌套的字段名', async () => {
    const data = {
      build_path: { build_path: '路径不能包含 ..' },
      output_path: { output_path: '路径不能包含 ..' },
      image_info: { default_build_path: { default_build_path: '路径不能包含 ..' } },
      default_output_path: ['不能为空'],
    };
    rejectWith(400, { code: 40000, message: '参数错误', data });
    const text = '构建目录：路径不能包含 ..；产物目录：路径不能包含 ..；镜像信息的默认构建目录：路径不能包含 ..；默认产物目录：不能为空';
    await expect(request.post('/packages/configs/')).rejects.toMatchObject({ message: text, friendlyMessage: text, data });
    expect(notify).toHaveBeenCalledWith(text);
  });

  it('唯一性校验只翻译模板中的字段列表，保留普通错误里的原始输入', async () => {
    const data = { non_field_errors: [
      '字段 source, registry_host, repository, image_name, image_tag 必须能构成唯一集合。',
      '镜像名 name 和标签 credential 已存在',
    ] };
    rejectWith(400, { code: 40000, message: '参数错误', data });
    const text = '镜像来源、镜像拉取地址、仓库、镜像名称、镜像标签的组合必须唯一。镜像名 name 和标签 credential 已存在';
    await expect(request.post('/packages/images/')).rejects.toMatchObject({ message: text, data });
  });

  it.each([
    ['字段 project, user 必须能构成唯一集合。', '项目、用户的组合必须唯一。'],
    ['字段 name, future_key 必须能构成唯一集合。', '字段组合必须唯一。'],
    ['release 与 release_id 必须指向同一发布', '两个发布参数必须指向同一发布'],
  ])('处理直接返回的校验正文 %s', async (message, expected) => {
    rejectWith(400, { code: 40000, message, data: null });
    await expect(request.post('/projects/')).rejects.toMatchObject({ message: expected, friendlyMessage: expected });
  });

  it('静默请求遇到业务校验错误也能取得详细原因', async () => {
    request.defaults.adapter = async (config) => ({
      config, status: 200, headers: {}, statusText: '',
      data: { code: 40001, message: '参数校验失败', data: { error: '版本号已占用' } },
    });
    await expect(request.post('/releases/', {}, { silent: true })).rejects.toMatchObject({
      message: '版本号已占用', friendlyMessage: '版本号已占用',
    });
    expect(notify).not.toHaveBeenCalled();
  });

  it('登录校验失败由登录页提示详细原因', async () => {
    rejectWith(400, { code: 40000, message: '参数错误', data: { detail: '请输入账号' } });
    await expect(request.post('/auth/login')).rejects.toMatchObject({ message: '请输入账号' });
    expect(notify).not.toHaveBeenCalled();
  });

  it.each([
    [400, '参数错误', { field: [], count: 3 }, '参数错误'],
    [400, '不能删除项目', { detail: '其他数据' }, '不能删除项目'],
    [500, '服务器内部错误', { detail: '数据库异常堆栈' }, '服务器内部错误'],
  ])('保留已有提示 %s %s', async (status, message, data, expected) => {
    rejectWith(status, { code: status * 100, message, data });
    await expect(request.get('/projects/')).rejects.toMatchObject({ message: expected, friendlyMessage: expected });
  });
});
