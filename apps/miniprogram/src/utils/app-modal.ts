export const showAppModal: typeof wx.showModal = (options) =>
  wx.showModal({
    confirmColor: "#a63729",
    ...(options.showCancel === false ? { confirmText: "知道了" } : {}),
    ...options,
  });
