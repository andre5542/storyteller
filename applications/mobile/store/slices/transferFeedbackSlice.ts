import { type PayloadAction, createSlice } from "@reduxjs/toolkit"

export const BOOK_IMPORT_STAGES = [
  "copying",
  "extracting",
  "parsing",
  "saving",
] as const

export type BookImportStage = (typeof BOOK_IMPORT_STAGES)[number]

export type TransferFeedbackState = {
  importStage: BookImportStage | null
  /** 0 to 1 while an imported book uploads to the server. */
  uploadProgress: number | null
  /** The title of the book whose audiobook the server is still packaging. */
  preparingAudiobook: string | null
  failure: string | null
  /** A message that isn't an error, like a book the server already has. */
  notice: string | null
}

const initialState: TransferFeedbackState = {
  importStage: null,
  uploadProgress: null,
  preparingAudiobook: null,
  failure: null,
  notice: null,
}

export const transferFeedbackSlice = createSlice({
  name: "transferFeedback",
  initialState,
  reducers: {
    bookImportStageChanged(state, action: PayloadAction<BookImportStage>) {
      state.importStage = action.payload
    },
    bookImportSettled(state) {
      state.importStage = null
    },
    audiobookPreparationStarted(state, action: PayloadAction<string>) {
      state.preparingAudiobook = action.payload
    },
    audiobookPreparationEnded(state) {
      state.preparingAudiobook = null
    },
    bookTransferFailed(state, action: PayloadAction<string>) {
      state.failure = action.payload
    },
    bookTransferFailureDismissed(state) {
      state.failure = null
    },
    bookUploadProgressed(state, action: PayloadAction<number>) {
      state.uploadProgress = Math.min(1, Math.max(0, action.payload))
    },
    bookUploadSettled(state) {
      state.uploadProgress = null
    },
    bookTransferNoticed(state, action: PayloadAction<string>) {
      state.notice = action.payload
    },
    bookTransferNoticeDismissed(state) {
      state.notice = null
    },
  },
})
