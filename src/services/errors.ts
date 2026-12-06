/** 保存相关的领域错误 */

/** 章节内容版本冲突（PUT 409）：服务器上已有更新的版本 */
export class ChapterConflictError extends Error {
  /** 服务器当前的版本时间戳，用于提示与重新加载 */
  readonly currentUpdatedAt: string | null

  constructor(message: string, currentUpdatedAt: string | null) {
    super(message)
    this.name = 'ChapterConflictError'
    this.currentUpdatedAt = currentUpdatedAt
  }
}
