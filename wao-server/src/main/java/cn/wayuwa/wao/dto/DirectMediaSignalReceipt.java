package cn.wayuwa.wao.dto;

/** 信令受理回执。 */
public record DirectMediaSignalReceipt(boolean accepted, long sentAt) {
}