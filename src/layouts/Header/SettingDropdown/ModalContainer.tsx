import {
  FeedbackModalContainer,
  FolderSelectorContainer,
  HelpDialogContainer,
  GlobalSearchModalContainer,
  SessionPickerModalContainer,
} from "@/components/modals";

export const ModalContainer = () => {
  return (
    <>
      <FolderSelectorContainer />
      <FeedbackModalContainer />
      <HelpDialogContainer />
      <GlobalSearchModalContainer />
      <SessionPickerModalContainer />
    </>
  );
};
