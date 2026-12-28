import { part, plural, T, useGT } from "gt-react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";

export function SettleAllDialog(props: {
  readonly open: boolean;
  readonly count: number;
  readonly kept: number;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}) {
  const gt = useGT();
  const { count, kept } = props;
  return (
    <AlertDialog open={props.open} onOpenChange={props.onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {gt`${plural({ count }, { one: part`Settle ${{ count }} older thread?`, other: part`Settle ${{ count }} older threads?` })}`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {kept > 0
              ? gt`${plural(
                  { count: kept },
                  {
                    one: part`${{ count: kept }} thread stays open because it is working, needs your answer or can't be changed from here.`,
                    other: part`${{ count: kept }} threads stay open because they are working, need your answer or can't be changed from here.`,
                  },
                )}`
              : gt`They move to Settled, where you can reopen them.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button
            disabled={count === 0}
            onClick={() => {
              props.onOpenChange(false);
              props.onConfirm();
            }}
          >
            {gt`${plural({ count }, { one: part`Settle ${{ count }} thread`, other: part`Settle ${{ count }} threads` })}`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
