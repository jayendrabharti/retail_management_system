"use client";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { MdOutlineBusiness } from "react-icons/md";
import { Fragment } from "react";
import { usePathname } from "next/navigation";
import { Button } from "./ui/button";
import Link from "next/link";

export default function BreadCrumb() {
  const pathname = usePathname();
  const externalViewer = pathname.startsWith("/external-tabs/");
  const segments = externalViewer ? ["external-tabs"] : pathname.split("/").filter(Boolean);
  return (
    <Breadcrumb>
      <BreadcrumbList>
        <BreadcrumbItem>
          <Link href={"/businesses"}>
            <Button variant={"ghost"} size={"icon"}>
              <MdOutlineBusiness />
            </Button>
          </Link>
        </BreadcrumbItem>
        {segments.map((segment, idx, arr) => {
            const href = "/" + arr.slice(0, idx + 1).join("/");
            const isLast = idx === arr.length - 1;
            const label = segment === "external-tabs" ? "External tabs"
              : segment.replace(/_/g, " ").replace(/^./, (character) => character.toUpperCase());
            return (
              <Fragment key={href}>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  {isLast ? (
                    <BreadcrumbPage>{label}</BreadcrumbPage>
                  ) : (
                    <BreadcrumbLink href={href}>{label}</BreadcrumbLink>
                  )}
                </BreadcrumbItem>
              </Fragment>
            );
          })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
