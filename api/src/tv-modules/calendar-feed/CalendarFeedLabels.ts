import type { CalendarFeedLocale } from 'taskview-api'
import type { CalendarFeedLabelSet } from './types'

export class CalendarFeedLabels {
  private static readonly sets: Record<CalendarFeedLocale, CalendarFeedLabelSet> = {
    en: {
      project: 'Project',
      assigneeYou: 'Assigned to you',
      assigneesYouAndOthers: 'Assigned to you and {n} more',
      assigneesCount: 'Number of assignees: {n}',
      open: 'Open in TaskView',
      untitled: 'Untitled task',
      subtaskOf: 'Subtask of',
    },
    ru: {
      project: 'Проект',
      assigneeYou: 'Назначено вам',
      assigneesYouAndOthers: 'Назначено вам и ещё {n}',
      assigneesCount: 'Число исполнителей: {n}',
      open: 'Открыть в TaskView',
      untitled: 'Задача без названия',
      subtaskOf: 'Подзадача',
    },
    de: {
      project: 'Projekt',
      assigneeYou: 'Ihnen zugewiesen',
      assigneesYouAndOthers: 'Ihnen und {n} weiteren zugewiesen',
      assigneesCount: 'Anzahl Zuständige: {n}',
      open: 'In TaskView öffnen',
      untitled: 'Aufgabe ohne Titel',
      subtaskOf: 'Unteraufgabe von',
    },
    es: {
      project: 'Proyecto',
      assigneeYou: 'Asignada a ti',
      assigneesYouAndOthers: 'Asignada a ti y {n} más',
      assigneesCount: 'Número de responsables: {n}',
      open: 'Abrir en TaskView',
      untitled: 'Tarea sin título',
      subtaskOf: 'Subtarea de',
    },
    'pt-BR': {
      project: 'Projeto',
      assigneeYou: 'Atribuída a você',
      assigneesYouAndOthers: 'Atribuída a você e mais {n}',
      assigneesCount: 'Número de responsáveis: {n}',
      open: 'Abrir no TaskView',
      untitled: 'Tarefa sem título',
      subtaskOf: 'Subtarefa de',
    },
  }

  static for(locale: CalendarFeedLocale): CalendarFeedLabelSet {
    return CalendarFeedLabels.sets[locale]
  }
}
