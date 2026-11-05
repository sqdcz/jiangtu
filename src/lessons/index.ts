import type { Lesson } from '../types'
import { lessonLinear } from './demoLinear'
import { lessonPythagoras } from './demoPythagoras'

/**
 * 内置示例课件。
 * 这些是手写的固定内容，用来在没有 AI 生成的情况下也能看到完整效果。
 * 真正用起来时，「＋新课件」输入题目，AI 会生成同样结构的剧本替换掉它们。
 */
export const DEMO_LESSONS: Lesson[] = [lessonLinear, lessonPythagoras]
