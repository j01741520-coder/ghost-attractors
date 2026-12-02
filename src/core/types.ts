/**
 * 数学层公共类型。本文件及同目录其它文件均为纯 TypeScript：
 * 不引用 DOM、不读全局变量、不产生副作用。
 */

/** 状态向量（只读，方程不得就地修改输入） */
export type State = readonly number[];

/** 参数对象（只读，键值均为数值） */
export type Params = Readonly<Record<string, number>>;

/**
 * 方程签名：输入状态向量与参数对象，输出导数向量。
 * 必须是无副作用纯函数：相同输入永远得到相同输出。
 */
export type DerivativeFn<P extends Params = Params> = (
  state: State,
  params: P,
) => number[];

/** 一个可积分系统的完整定义 */
export interface SystemSpec<P extends Params = Params> {
  readonly id: string;
  readonly label: string;
  /** 固定步长，不随帧率变化 */
  readonly dt: number;
  readonly dimension: number;
  readonly defaultParams: P;
  readonly defaultInitial: State;
  readonly derivative: DerivativeFn<P>;
}
