'use client';

import { zodResolver } from "@hookform/resolvers/zod"
import { useForm, useFormContext } from "react-hook-form"
import * as z from "zod"
import { Button } from "@/components/ui/button"
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  FormMessageTranslationContext,
} from "@/components/ui/form"
import { Input } from "@/components/ui/input"
import { Slider as UiSlider } from "@/components/ui/slider"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Textarea } from "@/components/ui/textarea"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Loader2, Star, PartyPopper, Check, ChevronsUpDown, Share2, Languages, Upload as UploadIcon, ArrowLeft, ArrowRight } from "lucide-react"
import { TextBlock } from '@/components/text-block'
import { submitFeedback } from "@/app/actions"
import { storage } from "@/lib/firebase"
import { ref, uploadBytes, getDownloadURL } from "firebase/storage"
import { useToast } from "@/hooks/use-toast"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { useState, useEffect, useMemo, useRef } from "react"
import { sanitizeOptions, coerceSelectValue } from '@/lib/select-utils';
import { Switch } from "@/components/ui/switch"
import { Label } from "@/components/ui/label"
import { cn } from "@/lib/utils"
import { provinces, ontarioCities } from "@/lib/location-data"
import { hospitalDepartments } from "@/lib/hospital-departments"
import { ontarioHospitals } from "@/lib/hospital-names"
import { Calendar } from "@/components/ui/calendar"
import { format } from "date-fns"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
// removed top-of-form alert; now we show a card under the submit area

// Import translation system and components
import { useTranslation, translateFieldLabel, translateOption, translateSectionTitle } from '@/lib/translations';
import { LanguageToggle } from '@/components/language-toggle';
import { FormFieldRenderer, type FieldDef } from '@/components/form-field-renderer';
import { isConditionMet } from '@/lib/field-conditions';
import { translateFormText, translateValidationMessage } from '@/lib/form-text-fr';
import { SignaturePad } from '@/components/signature-pad';
import {
  MultiTextField,
  MatrixField,
  LikertScaleField,
  PainScaleField,
  RankingField,
  FileUploadField,
  DateTimeField,
  ColorPickerField,
  RangeField,
  PercentageField,
  CurrencyField,
  CalculatedField,
} from '@/components/advanced-field-renderers';
import { PayPalMembershipPayment } from '@/components/paypal-membership-payment';
import { PayPalPayment } from '@/components/paypal-payment';

// FieldDef type is now imported from form-field-renderer


function buildZodSchema(fields: FieldDef[], requiredOverrides: Set<string>) {
  const schema: Record<string, z.ZodTypeAny> = {};
  const fieldMapById = new Map(fields.map((f) => [f.id, f]));
  fields.forEach((field) => {
    let fieldSchema: z.ZodTypeAny;

    // Helper to safely create a RegExp
    const createRegExp = (pattern: string) => {
      try {
        return new RegExp(pattern);
      } catch (e) {
        try {
          return new RegExp(JSON.parse(`"${pattern}"`));
        } catch (e2) {
          console.error("Invalid regex pattern:", pattern);
          return new RegExp('(?!)');
        }
      }
    }

    switch (field.type) {
      case 'text':
      case 'url': {
        let stringSchema = z.string();
        if (field.type === 'url') {
          stringSchema = stringSchema.url('Invalid URL.');
        }
        if (field.validation?.pattern) {
          stringSchema = stringSchema.regex(createRegExp(field.validation.pattern), 'Invalid format.');
        }
        fieldSchema = stringSchema;
        break;
      }
      case 'digital-signature': {
        // Signature is stored as a data URL (base64 PNG)
        let signatureSchema = z.string();
        if (field.validation?.pattern) {
          signatureSchema = signatureSchema.regex(createRegExp(field.validation.pattern), 'Invalid format.');
        }
        fieldSchema = signatureSchema;
        break;
      }
      case 'textarea': {
        let stringSchema = z.string();
        if (field.validation?.pattern) {
          stringSchema = stringSchema.regex(createRegExp(field.validation.pattern), 'Invalid format.');
        }
        fieldSchema = stringSchema;
        break;
      }
      case 'email': {
        let emailSchema = z.string().email('Invalid email address.');
        if (field.validation?.pattern) {
          emailSchema = emailSchema.regex(createRegExp(field.validation.pattern), 'Invalid format.');
        }
        fieldSchema = emailSchema;
        break;
      }
      case 'phone': {
        let phoneSchema = z.string();
        const phoneRegex = field.validation?.pattern
          ? createRegExp(field.validation.pattern)
          : /^\d{10}$/;
        phoneSchema = phoneSchema.regex(phoneRegex, 'Invalid phone number format.');
        fieldSchema = phoneSchema;
        break;
      }
      case 'date':
        fieldSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format (YYYY-MM-DD).');
        break;
      case 'time':
        fieldSchema = z.string().regex(/^\d{2}:\d{2}$/, 'Invalid time format (HH:MM).');
        break;
      case 'time-amount':
        fieldSchema = z.object({
          value: z.coerce.number().min(0),
          unit: z.enum(['days', 'hours'])
        });
        break;
      case 'number':
        fieldSchema = z.coerce.number();
        break;
      case 'select':
      case 'province-ca':
        fieldSchema = z.string();
        break;
      case 'city-on':
      case 'hospital-on':
      case 'department-on':
        fieldSchema = z.object({
          selection: z.string().optional(),
          other: z.string().optional(),
        }).refine(data => {
          // Only validate if selection exists
          if (data.selection === 'other') {
            return !!data.other;
          }
          return true;
        }, {
          message: 'Please specify',
          path: ['other'],
        });
        break;
      case 'duration-hm':
        fieldSchema = z.object({
          hours: z.coerce.number().min(0),
          minutes: z.coerce.number().min(0).max(59),
        });
        break;
      case 'duration-dh':
        fieldSchema = z.object({
          days: z.coerce.number().min(0),
          hours: z.coerce.number().min(0).max(23),
        });
        break;
      case 'radio':
        fieldSchema = z.string();
        break;
      case 'checkbox':
        fieldSchema = z.array(z.string());
        break;
      case 'slider':
        fieldSchema = z.coerce.number();
        break;
      case 'boolean-checkbox':
        fieldSchema = z.boolean().default(false);
        break;
      case 'anonymous-toggle':
        fieldSchema = z.boolean().default(false);
        break;
      case 'rating':
      case 'nps':
        fieldSchema = z.number().min(1, 'A rating is required.');
        break;
      case 'file-upload':
        fieldSchema = z.array(z.any()).optional();
        break;
      case 'multi-text':
        fieldSchema = z.array(z.string()).optional();
        break;
      case 'matrix-single':
        fieldSchema = z.record(z.string()).optional();
        break;
      case 'matrix-multiple':
        fieldSchema = z.record(z.array(z.string())).optional();
        break;
      case 'matrix-text':
        if (field.columns) {
          // If columns have types, validate them individually
          const columnValidators: Record<string, z.ZodTypeAny> = {};

          field.columns.forEach(col => {
            const translatedLabel = translateFieldLabel(col.label, 'en'); // Use base language for error messages

            if (col.type === 'email') {
              columnValidators[col.value] = z.string().email(`${translatedLabel}: Invalid email format`).or(z.literal(''));
            } else if (col.type === 'phone') {
              // Use proper regex for phone validation? For now just ensure it's not empty if we want
              // Since they are inside a matrix, often optional unless row is filled.
              // matrix validation is tricky because rows are dynamic.
              // We will use a loose phone regex if provided, or rely on input type="tel"
              columnValidators[col.value] = z.string().optional(); // We can make it strict if we want regex
            } else {
              columnValidators[col.value] = z.string().optional();
            }
          });

          fieldSchema = z.record(z.object(columnValidators)).optional();
        } else {
          fieldSchema = z.record(z.record(z.string())).optional();
        }
        break;
      case 'likert-scale':
        fieldSchema = z.string().optional();
        break;
      case 'pain-scale':
        fieldSchema = z.number().min(0).max(10).optional();
        break;
      case 'ranking':
        fieldSchema = z.array(z.string()).optional();
        break;
      case 'datetime':
        fieldSchema = z.object({ date: z.string(), time: z.string() }).optional();
        break;
      case 'color':
        fieldSchema = z.string().optional();
        break;
      case 'range':
        fieldSchema = z.object({ min: z.number(), max: z.number() }).optional();
        break;
      case 'percentage':
        fieldSchema = z.number().min(0).max(100).optional();
        break;
      case 'currency':
        fieldSchema = z.string().optional();
        break;
      case 'calculated':
        fieldSchema = z.string().optional();
        break;
      case 'boolean-row':
        fieldSchema = z.boolean();
        break;
      case 'paypal-membership':
        fieldSchema = z.any();
        break;
      case 'paypal-payment':
        fieldSchema = z.any();
        break;
      default:
        fieldSchema = z.any();
    }

    // Make base fields optional; we'll enforce conditional required in superRefine
    // A text box the respondent typed into and then cleared submits "" rather
    // than undefined, which failed format checks (e.g. the 10-digit phone
    // pattern) on optional questions. Treat blank text as "not answered";
    // required questions still fail in superRefine, which sees undefined.
    schema[field.id] = z.preprocess(
      v => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      fieldSchema.optional()
    );

    // Add automatic "other option" fields if configured
    if ((field as any).otherOption?.enabled && (field as any).otherOption?.optionValue && ['select', 'radio', 'checkbox'].includes(field.type)) {
      const otherFieldId = `${field.id}_otherValue`;
      // Always optional at this level. "Required" means required *when Other
      // is selected*, which superRefine enforces below. Requiring it here made
      // the box mandatory even when Other wasn't ticked (it is unmounted then,
      // so its value is undefined), blocking every submission.
      schema[otherFieldId] = z.preprocess(
        v => (typeof v === 'string' && v.trim() === '' ? undefined : v),
        z.string().optional()
      );
    }
  });
  const base = z.object(schema);
  return base.superRefine((values: Record<string, any>, ctx) => {
    const isEmpty = (f: FieldDef, v: any): boolean => {
      if (v == null) return true;
      switch (f.type) {
        case 'checkbox':
        case 'file-upload':
        case 'multi-text':
        case 'ranking':
          return !Array.isArray(v) || v.length === 0;
        case 'city-on':
        case 'hospital-on':
        case 'department-on':
          // Check if object exists and has a valid selection
          return typeof v !== 'object' || !v.selection || v.selection === '' || (v.selection === 'other' && (!v.other || v.other.trim() === ''));
        case 'matrix-single':
        case 'matrix-multiple':
        case 'matrix-text':
          if (typeof v !== 'object') return true;
          const matrixKeys = Object.keys(v);
          if (matrixKeys.length === 0) return true;
          // For matrix-text, let's also check if cells are empty
          if (f.type === 'matrix-text') {
            return !Object.values(v).some(row =>
              row && typeof row === 'object' && Object.values(row).some(cell =>
                typeof cell === 'string' && cell.trim() !== ''
              )
            );
          }
          return false;
        case 'duration-hm':
        case 'duration-dh':
        case 'time-amount':
          return false;
        case 'datetime':
          return !v?.date && !v?.time;
        case 'range':
          return v?.min === undefined || v?.max === undefined;
        case 'boolean-checkbox':
          // Required consent checkboxes must be explicitly checked.
          return v !== true;
        case 'anonymous-toggle':
        case 'boolean-row':
          return v === undefined;
        case 'paypal-membership':
        case 'paypal-payment':
          return !v || v.status !== 'paid';
        default:
          return typeof v === 'string' && v.trim() === '';
      }
    };

    // Shared with the renderer's shouldShowField so a question is never hidden
    // on screen yet still required here.
    const isVisible = (f: FieldDef): boolean =>
      isConditionMet(f, f.conditionField ? values[f.conditionField] : undefined,
        f.conditionField ? fieldMapById.get(f.conditionField)?.type : undefined);

    for (const f of fields) {
      const must = (f.validation?.required || requiredOverrides.has(f.id)) && f.type !== 'anonymous-toggle';
      if (!must) continue;
      if (!isVisible(f)) continue; // skip hidden questions
      const v = values[f.id];
      if (isEmpty(f, v)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'This field is required.', path: [f.id] });
      }

      // Validate automatic "other option" fields when required and shown
      if ((f as any).otherOption?.enabled && (f as any).otherOption?.required && (f as any).otherOption?.optionValue) {
        const triggerValue = (f as any).otherOption.optionValue;
        const mainValue = values[f.id];
        let isOtherSelected = false;

        if (f.type === 'checkbox' && Array.isArray(mainValue)) {
          isOtherSelected = mainValue.includes(triggerValue);
        } else {
          isOtherSelected = mainValue === triggerValue;
        }

        if (isOtherSelected) {
          const otherFieldId = `${f.id}_otherValue`;
          const otherValue = values[otherFieldId];
          if (!otherValue || (typeof otherValue === 'string' && otherValue.trim() === '')) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: 'This field is required.',
              path: [otherFieldId]
            });
          }
        }
      }
    }
  });
}

function Rating({ field }: { field: any }) {
  const [hover, setHover] = useState(0);
  return (
    <div className="flex items-center space-x-1">
      {[...Array(5)].map((_, index) => {
        const ratingValue = index + 1;
        return (
          <Star
            key={ratingValue}
            className={`h-8 w-8 cursor-pointer transition-colors ${ratingValue <= (hover || field.value || 0)
              ? 'text-yellow-400 fill-yellow-400'
              : 'text-gray-300'
              }`}
            onClick={() => field.onChange(ratingValue)}
            onMouseEnter={() => setHover(ratingValue)}
            onMouseLeave={() => setHover(0)}
          />
        );
      })}
    </div>
  );
}

function NpsScale({ field }: { field: any }) {
  return (
    <div className="grid grid-cols-5 sm:grid-cols-10 gap-2">
      {[...Array(10)].map((_, index) => {
        const value = index + 1;
        return (
          <Button
            key={value}
            type="button"
            variant={field.value === value ? "default" : "outline"}
            onClick={() => field.onChange(value)}
            className="w-10 h-10 rounded-full text-sm"
          >
            {value}
          </Button>
        );
      })}
    </div>
  );
}

function SelectWithOtherField({ field, options, label, isFrench = false }: { field: any; options: { label: string; value: string }[]; label: string; isFrench?: boolean; }) {
  const { control, watch } = useFormContext();
  const selection = watch(`${field.name}.selection`);

  return (
    <div className="space-y-4">
      <FormField
        control={control}
        name={`${field.name}.selection`}
        render={({ field: selectionField }) => (
          <FormItem>
            {/* label suppressed to avoid redundancy; placeholder covers */}
            <Select onValueChange={selectionField.onChange} value={coerceSelectValue(selectionField.value)}>
              <FormControl>
                <SelectTrigger className="w-full sm:max-w-md">
                  <SelectValue placeholder={isFrench ? `Sélectionnez ${label.toLowerCase() === 'city' ? 'une ville' : label.toLowerCase() === 'department' ? 'un département' : label.toLowerCase() === 'hospital' ? 'un hôpital' : 'une option'}` : `Select a ${label.toLowerCase()}`} />
                </SelectTrigger>
              </FormControl>
              <SelectContent>
                {sanitizeOptions(options).map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {translateOption(option.label, isFrench ? 'fr' : 'en')}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FormMessage />
          </FormItem>
        )}
      />
      {selection === 'other' && (
        <FormField
          control={control}
          name={`${field.name}.other`}
          render={({ field: otherField }) => (
            <FormItem>
              <FormControl>
                <Input {...otherField} value={otherField.value ?? ''} placeholder={isFrench ? 'Veuillez préciser…' : 'Please specify…'} className="w-full sm:max-w-md" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      )}
    </div>
  );
}

function SearchableSelectWithOtherField({ field, options, label, isFrench = false }: { field: any; options: { label: string; value: string }[]; label: string; isFrench?: boolean; }) {
  const { control, watch } = useFormContext();
  const selection = watch(`${field.name}.selection`);
  const [open, setOpen] = useState(false);
  const [searchValue, setSearchValue] = useState('');

  const filteredOptions = useMemo(() => {
    if (!searchValue) return options;
    return options.filter(option =>
      option.label.toLowerCase().includes(searchValue.toLowerCase())
    );
  }, [options, searchValue]);

  const selectedOption = options.find(option => option.value === selection);

  return (
    <div className="space-y-4">
      <FormField
        control={control}
        name={`${field.name}.selection`}
        render={({ field: selectionField }) => (
          <FormItem>
            {/* label suppressed to avoid redundancy; button text covers */}
            <Popover open={open} onOpenChange={setOpen}>
              <PopoverTrigger asChild>
                <FormControl>
                  <Button
                    variant="outline"
                    role="combobox"
                    aria-expanded={open}
                    className="w-full sm:max-w-md justify-between font-normal"
                  >
                    {selectedOption ? translateOption(selectedOption.label, isFrench ? 'fr' : 'en') : (isFrench ? `Sélectionnez ${label.toLowerCase() === 'hospital' ? 'un hôpital' : label.toLowerCase() === 'department' ? 'un département' : label.toLowerCase() === 'city' ? 'une ville' : 'une option'}...` : `Select a ${label.toLowerCase()}...`)}
                    <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </FormControl>
              </PopoverTrigger>
              <PopoverContent className="w-full p-0" align="start">
                <div className="p-2">
                  <Input
                    placeholder={isFrench ? `Rechercher ${label.toLowerCase() === 'hospital' ? 'un hôpital' : label.toLowerCase() === 'department' ? 'un département' : label.toLowerCase() === 'city' ? 'une ville' : 'une option'}...` : `Search ${label.toLowerCase()}...`}
                    value={searchValue}
                    onChange={(e) => setSearchValue(e.target.value)}
                    className="mb-2"
                  />
                </div>
                <div className="max-h-60 overflow-y-auto">
                  {filteredOptions.length === 0 ? (
                    <div className="p-2 text-sm text-muted-foreground">
                      {isFrench ? `${label.toLowerCase() === 'hospital' ? 'Aucun hôpital trouvé.' : label.toLowerCase() === 'department' ? 'Aucun département trouvé.' : label.toLowerCase() === 'city' ? 'Aucune ville trouvée.' : 'Aucune option trouvée.'}` : `No ${label.toLowerCase()} found.`}
                    </div>
                  ) : (
                    filteredOptions.map((option) => (
                      <div
                        key={option.value}
                        className="flex items-center px-2 py-1.5 text-sm cursor-pointer hover:bg-accent hover:text-accent-foreground"
                        onClick={() => {
                          selectionField.onChange(option.value);
                          setOpen(false);
                          setSearchValue('');
                        }}
                      >
                        <Check
                          className={`mr-2 h-4 w-4 ${selection === option.value ? "opacity-100" : "opacity-0"
                            }`}
                        />
                        {translateOption(option.label, isFrench ? 'fr' : 'en')}
                      </div>
                    ))
                  )}
                </div>
              </PopoverContent>
            </Popover>
            <FormMessage />
          </FormItem>
        )}
      />
      {selection === 'other' && (
        <FormField
          control={control}
          name={`${field.name}.other`}
          render={({ field: otherField }) => (
            <FormItem>
              <FormControl>
                <Input {...otherField} value={otherField.value ?? ''} placeholder={isFrench ? 'Veuillez préciser…' : 'Please specify…'} className="w-full sm:max-w-md" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      )}
    </div>
  );
}

function OntarioCityField({ field, isFrench = false }: { field: any; isFrench?: boolean; }) {
  return <SelectWithOtherField field={field} options={ontarioCities} label="City" isFrench={isFrench} />;
}

function OntarioHospitalField({ field, isFrench = false }: { field: any; isFrench?: boolean; }) {
  return <SearchableSelectWithOtherField field={field} options={ontarioHospitals} label="Hospital" isFrench={isFrench} />;
}

function DurationHmField({ field }: { field: any }) {
  const { control } = useFormContext();
  return (
    <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4">
      <FormField
        control={control}
        name={`${field.name}.hours`}
        render={({ field: hoursField }) => (
          <FormItem className="flex-1">
            <FormLabel>Hours</FormLabel>
            <FormControl>
              <Input type="number" min="0" {...hoursField} value={hoursField.value ?? ''} className="max-w-24" />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={control}
        name={`${field.name}.minutes`}
        render={({ field: minutesField }) => (
          <FormItem className="flex-1">
            <FormLabel>Minutes</FormLabel>
            <FormControl>
              <Input type="number" min="0" max="59" {...minutesField} value={minutesField.value ?? ''} className="max-w-24" />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </div>
  );
}

function DurationDhField({ field }: { field: any }) {
  const { control } = useFormContext();
  return (
    <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4">
      <FormField
        control={control}
        name={`${field.name}.days`}
        render={({ field: daysField }) => (
          <FormItem className="flex-1">
            <FormLabel>Days</FormLabel>
            <FormControl>
              <Input type="number" min="0" {...daysField} value={daysField.value ?? ''} className="max-w-24" />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={control}
        name={`${field.name}.hours`}
        render={({ field: hoursField }) => (
          <FormItem className="flex-1">
            <FormLabel>Hours</FormLabel>
            <FormControl>
              <Input type="number" min="0" max="23" {...hoursField} value={hoursField.value ?? ''} className="max-w-24" />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </div>
  );
}

function DateField({ field, isFrench }: { field: any; isFrench?: boolean }) {
  const t = useTranslation(isFrench ? 'fr' : 'en');
  // Parse date string as local date (add T00:00:00 to prevent timezone shifts)
  const selected = field.value ? new Date(field.value + 'T00:00:00') : undefined;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" className="w-[240px] justify-start text-left font-normal">
          {selected ? format(selected, 'yyyy-MM-dd') : <span className="text-muted-foreground">{t.pickADate}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="p-0" align="start">
        <Calendar
          mode="single"
          selected={selected}
          defaultMonth={selected || new Date()}
          onSelect={(d) => field.onChange(d ? format(d, 'yyyy-MM-dd') : '')}
          disabled={(date) => {
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            const compareDate = new Date(date);
            compareDate.setHours(0, 0, 0, 0);
            return compareDate > today || compareDate < new Date('1900-01-01');
          }}
          initialFocus
        />
      </PopoverContent>
    </Popover>
  );
}

function TimeAmountField({ field }: { field: any }) {
  const value = field.value?.value ?? '';
  const unit = field.value?.unit ?? 'hours';
  return (
    <div className="flex items-center gap-3">
      <Input
        type="number"
        min="0"
        value={value}
        onChange={(e) => field.onChange({ value: Number(e.target.value || 0), unit })}
        className="w-28"
      />
      <Select onValueChange={(u) => field.onChange({ value: Number(value || 0), unit: u })} defaultValue={unit}>
        <SelectTrigger className="w-36">
          <SelectValue placeholder="Unit" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="hours">Hours</SelectItem>
          <SelectItem value="days">Days</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}


// renderField function moved inside FeedbackForm component to fix React hooks usage

/**
 * `embedded`: rendered inside an iframe on another site (the /embed route).
 * The form then drops its outer card chrome, reports its height to the host
 * page so the frame can grow with it, and avoids pop-ups that would open in
 * the middle of a tall frame where the visitor can't see them.
 */
const identityMessage = (message: string) => message;

export default function FeedbackForm({
  survey,
  embedded = false,
  initialLanguage = 'en',
  hideLanguageToggle = false,
}: {
  survey: any;
  embedded?: boolean;
  /** Language to start in, e.g. French when embedded on the site's French pages. */
  initialLanguage?: 'en' | 'fr';
  /** Hide the EN/FR switch, when the host page already decides the language. */
  hideLanguageToggle?: boolean;
}) {
  const { toast } = useToast();
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [pendingDraft, setPendingDraft] = useState<any | null>(null);
  const [submitErrors, setSubmitErrors] = useState<{ id: string; label: string }[]>([]);
  const [showAllMissing, setShowAllMissing] = useState(false);
  const [isFrench, setIsFrench] = useState(initialLanguage === 'fr');
  const appearance = survey.appearance || {};
  const t = useTranslation(isFrench ? 'fr' : 'en');
  // Step-by-step mode: one section per screen with Back / Continue, so a
  // multi-section form doesn't read as one long scroll.
  const multiStep = survey.multiStep === true && (survey.sections || []).length > 1;
  const stepCount = multiStep ? survey.sections.length : 1;
  const [step, setStep] = useState(0);
  const isLastStep = !multiStep || step >= stepCount - 1;
  const formRootRef = useRef<HTMLDivElement>(null);

  // Flatten all fields (including groups) from all sections for schema
  const allFields: FieldDef[] = survey.sections.flatMap((section: any) =>
    section.fields.flatMap((f: FieldDef) => (f.type === 'group' ? (f.fields || []) : [f]))
  );

  // Section-level required overrides (allRequired)
  const requiredOverrides = useMemo(() => {
    const ids = new Set<string>();
    (survey.sections || []).forEach((section: any) => {
      if (section.allRequired) {
        (section.fields || []).forEach((f: any) => {
          if (f.type === 'group') {
            (f.fields || []).forEach((sf: any) => ids.add(sf.id));
          } else {
            ids.add(f.id);
          }
        });
      }
    });
    return ids;
  }, [survey.sections]);

  const formSchema = useMemo(() => buildZodSchema(allFields, requiredOverrides), [allFields, requiredOverrides]);
  // Spam signals sent alongside (not inside) the answers. Bots fill every
  // input, including this one people never see, and submit far faster than
  // a person can read a form. The server decides what to do with them.
  const honeypotRef = useRef<HTMLInputElement>(null);
  const formStartedAt = useRef(Date.now());

  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: {},
    shouldUnregister: true,
  });
  const { formState, watch } = form;
  const { isSubmitting } = formState;

  // A map to quickly look up field definitions
  const fieldMap = new Map(allFields.map((f) => [f.id, f]));

  // Watch all form values to evaluate conditional logic
  const watchedValues = watch();

  // Local draft save/restore
  const draftKey = useMemo(() => `survey-draft:${survey.id}`, [survey.id]);

  // Embedded: tell the host page how tall the form is, so the iframe can size
  // itself to fit (no inner scrollbar), and bring the frame into view when the
  // thank-you message replaces the form.
  useEffect(() => {
    if (!embedded || typeof window === 'undefined' || window.parent === window) return;
    const root = document.getElementById('scago-embed-root');
    if (!root) return;
    let last = 0;
    const post = () => {
      const height = Math.ceil(root.getBoundingClientRect().height);
      if (height === last) return;
      last = height;
      window.parent.postMessage({ type: 'scago-form:height', height }, '*');
    };
    post();
    const observer = new ResizeObserver(post);
    observer.observe(root);
    return () => observer.disconnect();
  }, [embedded]);

  useEffect(() => {
    if (!embedded || !isSubmitted || typeof window === 'undefined' || window.parent === window) return;
    window.parent.postMessage({ type: 'scago-form:scroll-top' }, '*');
  }, [embedded, isSubmitted]);

  useEffect(() => {
    if (!survey.saveProgressEnabled) return;
    try {
      const saved = localStorage.getItem(draftKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        const showModal = survey.resumeSettings?.showResumeModal !== false; // default true
        if (showModal) {
          setPendingDraft(parsed);
          setResumeOpen(true);
        } else {
          form.reset(parsed);
          toast({ title: 'Resume where you left off?', description: 'We restored your saved progress. You can continue or clear to start over.' });
        }
      }
    } catch { }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey, survey.saveProgressEnabled, survey.resumeSettings]);

  useEffect(() => {
    if (!survey.saveProgressEnabled) return;
    const subscription = form.watch((value) => {
      try {
        localStorage.setItem(draftKey, JSON.stringify(value));
      } catch { }
    });
    return () => subscription.unsubscribe();
  }, [draftKey, form, survey.saveProgressEnabled]);

  const clearDraft = () => {
    try { localStorage.removeItem(draftKey); } catch { }
    try { form.reset({} as any); } catch { }
    toast({ title: 'Cleared saved progress', description: 'You can start fresh now.' })
  };

  async function onSubmit(values: z.infer<typeof formSchema>) {
    setSubmitErrors([]);
    // Get or create session ID for tracking related submissions
    const sessionId = sessionStorage.getItem(`feedbackSession_${survey.id}`);
    const finalSessionId = sessionId || `session_${Date.now()}_${Math.random().toString(36).substring(2, 11)}`;
    if (!sessionId) {
      sessionStorage.setItem(`feedbackSession_${survey.id}`, finalSessionId);
    }

    // Process file uploads before submitting to Firestore
    const processedValues = { ...values };
    try {
      for (const field of allFields) {
        if (field.type === 'file-upload') {
          const fieldValue = values[field.id];
          // If field value is already uploaded metadata (array of objects with url), keep as-is
          if (Array.isArray(fieldValue) && fieldValue.length > 0 && typeof fieldValue[0] === 'object' && fieldValue[0]?.url) {
            processedValues[field.id] = fieldValue;
            continue;
          }
          if (Array.isArray(fieldValue) && fieldValue.length > 0) {
            const uploadPromises = fieldValue.map(async (file: any) => {
              // Use duck-typing instead of instanceof to handle cross-realm File objects
              if (file && typeof file === 'object' && typeof file.name === 'string' && typeof file.size === 'number' && typeof file.arrayBuffer === 'function') {
                // Sanitize filename and add timestamp to avoid collisions
                const safeName = file.name.replace(/[^a-zA-Z0-9.]/g, '_');
                const filePath = `submissions/${survey.id}/${finalSessionId}/${Date.now()}_${safeName}`;
                const storageRef = ref(storage, filePath);
                // Set contentType explicitly; some browsers report empty for .doc etc.
                const contentType = file.type || 'application/octet-stream';
                const snapshot = await uploadBytes(storageRef, file, { contentType });
                const downloadUrl = await getDownloadURL(snapshot.ref);
                return {
                  name: file.name,
                  url: downloadUrl,
                  size: file.size,
                  type: file.type,
                  path: filePath,
                  uploadedAt: new Date().toISOString()
                };
              }
              // Already metadata object with url — keep it
              if (file && typeof file === 'object' && file.url) {
                return file;
              }
              return null; // Skip unrecognized values
            });
            const results = (await Promise.all(uploadPromises)).filter(Boolean);
            processedValues[field.id] = results.length > 0 ? results : undefined;
            if (results.length > 0) {
              form.setValue(field.id, results, { shouldDirty: true, shouldTouch: true });
            }
          } else {
            // No file selected — remove the key so Firestore doesn't store undefined/empty
            delete processedValues[field.id];
          }
        }
      }
    } catch (uploadError: any) {
      console.error('File upload failed:', uploadError);
      const errMsg = uploadError?.message || uploadError?.code || String(uploadError);
      toast({
        title: "Upload Failed",
        description: errMsg || "There was an error uploading your files. Please try again.",
        variant: "destructive",
      });
      return;
    }

    // Strip undefined values to prevent Firestore errors
    for (const key of Object.keys(processedValues)) {
      if (processedValues[key] === undefined) {
        delete processedValues[key];
      }
    }

    const result = await submitFeedback(survey.id, processedValues, finalSessionId, {
      honeypot: honeypotRef.current?.value || '',
      elapsedMs: Date.now() - formStartedAt.current,
      language: isFrench ? 'fr' : 'en',
      requestToken: typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('r') || undefined : undefined,
    });
    if (result.error) {
      toast({
        title: isFrench ? "Échec de l'envoi" : "Submission Failed",
        description: isFrench ? translateValidationMessage(result.error) : result.error,
        variant: "destructive",
      });
    } else {
      // Store the session ID if returned from server
      if (result.sessionId) {
        sessionStorage.setItem(`feedbackSession_${survey.id}`, result.sessionId);
      }

      setIsSubmitted(true);
      clearDraft();
    }
  }

  function sectionFieldIds(section: any): string[] {
    return (section?.fields || []).flatMap((f: any) =>
      f.type === 'group' ? (f.fields || []).map((sf: any) => sf.id) : f.type === 'text-block' ? [] : [f.id]
    );
  }

  function scrollFormToTop() {
    if (typeof window === 'undefined') return;
    if (embedded && window.parent !== window) {
      window.parent.postMessage({ type: 'scago-form:scroll-top' }, '*');
    } else {
      formRootRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function goToStep(next: number) {
    setStep(next);
    setSubmitErrors([]);
    scrollFormToTop();
  }

  async function goNext() {
    const ids = sectionFieldIds(survey.sections[step]);
    const ok = ids.length === 0 ? true : await form.trigger(ids as any, { shouldFocus: true });
    if (ok) goToStep(Math.min(step + 1, stepCount - 1));
  }

  function onInvalid(errors: any) {
    try {
      const ids = Object.keys(errors || {});
      if (ids.length > 0 && multiStep) {
        // Send the visitor back to the first step that still has a problem.
        const firstStep = survey.sections.findIndex((section: any) => sectionFieldIds(section).some((id) => ids.includes(id)));
        if (firstStep >= 0 && firstStep !== step) setStep(firstStep);
      }
      if (ids.length > 0) {
        const items = ids.map((id) => ({ id, label: translateFieldLabel((fieldMap.get(id) as any)?.label || id, isFrench ? 'fr' : 'en') }));
        setSubmitErrors(items);
        const firstId = ids[0];
        const el = document.getElementById(`field-${firstId}`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        toast({
          title: isFrench ? 'Veuillez remplir les champs obligatoires' : 'Please complete required fields',
          description: isFrench
            ? `${ids.length} champ${ids.length > 1 ? 's' : ''} à vérifier.`
            : `${ids.length} field${ids.length > 1 ? 's' : ''} need${ids.length > 1 ? '' : 's'} your attention.`,
          variant: 'destructive'
        });
      }
    } catch { }
  }

  if (isSubmitted) {
    const thankYou = (survey as any).thankYouSettings || {
      icon: 'checkmark',
      title: t.thankYou,
      description: t.submissionReceived,
      showButton: true,
      buttonText: t.submitAnother,
      themeColor: '#22c55e'
    };

    const Icon = thankYou.icon === 'party' ? PartyPopper :
      thankYou.icon === 'star' ? Star :
        thankYou.icon === 'checkmark' ? Check : null;

    return (
      <Card className={`w-full max-w-4xl mx-auto ${embedded ? 'border-0 bg-transparent shadow-none' : 'shadow-lg max-sm:border-0 max-sm:shadow-none'}`}>
        <CardHeader className="text-center px-2 py-10 sm:px-6 sm:py-12">
          {Icon && (
            <div className="mx-auto flex items-center justify-center w-20 h-20 rounded-full bg-opacity-10 mb-6" style={{ backgroundColor: `${thankYou.themeColor || '#22c55e'}1A` }}>
              <Icon className="w-10 h-10" style={{ color: thankYou.themeColor || '#22c55e' }} />
            </div>
          )}
          <CardTitle className="text-2xl lg:text-3xl" style={{ color: thankYou.themeColor && thankYou.icon === 'none' ? thankYou.themeColor : undefined }}>
            {thankYou.title ? translateFormText(thankYou.title, isFrench ? 'fr' : 'en') : t.thankYou}
          </CardTitle>
          <CardDescription className="text-base lg:text-lg mt-2 whitespace-pre-wrap">
            {thankYou.description ? translateFormText(thankYou.description, isFrench ? 'fr' : 'en') : t.submissionReceived}
          </CardDescription>
        </CardHeader>
        {thankYou.showButton !== false && (
          <CardContent className="flex justify-center pb-12">
            <Button
              type="button"
              onClick={() => {
                if (thankYou.buttonLink) {
                  window.location.href = thankYou.buttonLink;
                } else {
                  clearDraft();
                  setIsSubmitted(false);
                  setStep(0);
                  try { (form as any)?.reset({}); } catch { }
                }
              }}
              size="lg"
              className="px-8"
              style={{
                backgroundColor: thankYou.themeColor || undefined,
                color: thankYou.themeColor ? '#fff' : undefined
              }}
            >
              {thankYou.buttonText ? translateFormText(thankYou.buttonText, isFrench ? 'fr' : 'en') : t.submitAnother}
            </Button>
          </CardContent>
        )}
      </Card>
    );
  }

  const shouldShowField = (fieldDef: FieldDef) =>
    isConditionMet(
      fieldDef,
      fieldDef.conditionField ? watchedValues[fieldDef.conditionField] : undefined,
      fieldDef.conditionField ? fieldMap.get(fieldDef.conditionField)?.type : undefined
    );


  const cardShadowClass = appearance.cardShadow === 'none' ? '' : appearance.cardShadow === 'lg' ? 'shadow-2xl' : appearance.cardShadow === 'md' ? 'shadow-xl' : 'shadow-lg';
  const titleSizeClass = appearance.cardTitleSize === 'xl' ? 'text-3xl' : appearance.cardTitleSize === 'md' ? 'text-xl' : appearance.cardTitleSize === 'sm' ? 'text-lg' : 'text-2xl';
  const sectionTitleSizeClass = appearance.sectionTitleSize === 'xl' ? 'text-2xl' : appearance.sectionTitleSize === 'md' ? 'text-lg' : appearance.sectionTitleSize === 'sm' ? 'text-base' : 'text-xl';
  const labelSizeClass = appearance.labelSize === 'xs' ? 'text-xs' : appearance.labelSize === 'md' ? 'text-sm' : 'text-xs';

  // renderField function moved inside component to fix React hooks usage
  const renderField = (fieldConfig: FieldDef, form: any, isFrench: boolean = false) => {
    const { control } = form;

    // Translate the field label
    const translatedLabel = translateFieldLabel(fieldConfig.label, isFrench ? 'fr' : 'en');

    // A single tick box reads as "[ ] statement": box first, and the whole
    // statement is its label, so clicking the text ticks it too.
    if (fieldConfig.type === 'boolean-checkbox') {
      return (
        <FormField
          key={fieldConfig.id}
          control={control}
          name={fieldConfig.id}
          render={({ field }) => (
            <FormItem className={fieldConfig.className}>
              <div className="flex items-start gap-3">
                <FormControl>
                  <Checkbox className="mt-0.5 h-5 w-5 rounded-[4px]" checked={field.value === true} onCheckedChange={(v) => field.onChange(v === true)} />
                </FormControl>
                <FormLabel className="font-normal leading-snug cursor-pointer">
                  {translatedLabel}
                  {fieldConfig.validation?.required && (
                    <span className="text-destructive ml-1" aria-hidden="true">*</span>
                  )}
                </FormLabel>
              </div>
              <FormMessage />
            </FormItem>
          )}
        />
      );
    }

    return (
      <FormField
        key={fieldConfig.id}
        control={control}
        name={fieldConfig.id}
        render={({ field }) => (
          <FormItem className={fieldConfig.className}>
            {fieldConfig.type !== 'boolean-row' && (
              <FormLabel>
                {translatedLabel}
                {fieldConfig.validation?.required && (
                  <span className="text-destructive ml-1">*</span>
                )}
              </FormLabel>
            )}
            <FormControl>
              {(() => {
                const fieldWithValue = { ...field, value: field.value ?? '' };
                switch (fieldConfig.type) {
                  case 'text':
                    return <Input {...fieldWithValue} className="w-full sm:max-w-md" placeholder={fieldConfig.placeholder ? translateFieldLabel(fieldConfig.placeholder, isFrench ? 'fr' : 'en') : undefined} />;
                  case 'url':
                    return <Input type="url" {...fieldWithValue} className="w-full sm:max-w-md" placeholder={fieldConfig.placeholder ? translateFieldLabel(fieldConfig.placeholder, isFrench ? 'fr' : 'en') : "https://example.com"} />;
                  case 'email':
                    return <Input type="email" {...fieldWithValue} className="w-full sm:max-w-md" placeholder={fieldConfig.placeholder ? translateFieldLabel(fieldConfig.placeholder, isFrench ? 'fr' : 'en') : t.enterEmail} />;
                  case 'phone':
                    return <Input type="tel" {...fieldWithValue} className="w-full sm:max-w-md" placeholder={fieldConfig.placeholder ? translateFieldLabel(fieldConfig.placeholder, isFrench ? 'fr' : 'en') : t.enterPhoneNumber} />;
                  case 'digital-signature':
                    return (
                      <SignaturePad
                        value={field.value || ''}
                        onChange={field.onChange}
                        placeholder={t.typeYourSignatureHere}
                      />
                    );
                  case 'date':
                    return <DateField field={field} isFrench={isFrench} />;
                  case 'time':
                    return <Input type="time" {...fieldWithValue} className="w-full sm:max-w-md" />;
                  case 'number':
                    return <Input type="number" {...fieldWithValue} className="w-full sm:max-w-md" />;
                  case 'textarea':
                    return <Textarea {...fieldWithValue} className="w-full sm:max-w-2xl" />;
                  case 'select':
                  case 'province-ca':
                    const options = fieldConfig.type === 'province-ca' ? provinces : fieldConfig.options || [];
                    return (
                      <Select onValueChange={field.onChange} value={coerceSelectValue(field.value)}>
                        <SelectTrigger className="w-full sm:max-w-md">
                          <SelectValue placeholder={translateOption("Select an option", isFrench ? 'fr' : 'en')} />
                        </SelectTrigger>
                        <SelectContent>
                          {sanitizeOptions(options).map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              {translateOption(option.label, isFrench ? 'fr' : 'en')}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    );
                  case 'department-on':
                    return <SelectWithOtherField field={field} options={hospitalDepartments} label={isFrench ? 'Department' : 'Department'} isFrench={isFrench} />;
                  case 'city-on':
                    return <OntarioCityField field={field} isFrench={isFrench} />;
                  case 'hospital-on':
                    return <OntarioHospitalField field={field} isFrench={isFrench} />;
                  case 'duration-hm':
                    return <DurationHmField field={field} />;
                  case 'duration-dh':
                    return <DurationDhField field={field} />;
                  case 'time-amount':
                    return <TimeAmountField field={field} />;
                  case 'radio':
                    // Controlled (value, not defaultValue) so a restored draft
                    // shows its saved choice instead of looking unanswered.
                    return (
                      <RadioGroup onValueChange={field.onChange} value={field.value ?? ''} className="flex flex-row flex-wrap gap-4">
                        {fieldConfig.options?.map((option) => (
                          <FormItem key={option.value} className="flex items-center space-x-3 space-y-0">
                            <FormControl>
                              <RadioGroupItem value={option.value} />
                            </FormControl>
                            <FormLabel className="font-normal cursor-pointer">{translateOption(option.label, isFrench ? 'fr' : 'en')}</FormLabel>
                          </FormItem>
                        ))}
                        {(fieldConfig as any).otherOption?.enabled && (
                          <FormItem className="flex items-center space-x-3 space-y-0">
                            <FormControl>
                              <RadioGroupItem value={(fieldConfig as any).otherOption?.optionValue || 'other'} id={`${fieldConfig.id}_other`} />
                            </FormControl>
                            <FormLabel htmlFor={`${fieldConfig.id}_other`} className="font-normal cursor-pointer">
                              {translateFieldLabel((fieldConfig as any).otherOption?.label || 'Other', isFrench ? 'fr' : 'en')}
                            </FormLabel>
                          </FormItem>
                        )}
                      </RadioGroup>
                    );
                  case 'checkbox':
                    return (
                      <div className="space-y-2">
                        {fieldConfig.options?.map((option) => (
                          <FormItem key={option.value} className="flex flex-row items-start space-x-3 space-y-0">
                            <FormControl>
                              <Checkbox
                                checked={field.value?.includes(option.value)}
                                onCheckedChange={(checked) => {
                                  const currentValue = field.value || [];
                                  if (checked) {
                                    field.onChange([...currentValue, option.value]);
                                  } else {
                                    field.onChange(currentValue.filter((v: string) => v !== option.value));
                                  }
                                }}
                              />
                            </FormControl>
                            <FormLabel className="font-normal">{translateOption(option.label, isFrench ? 'fr' : 'en')}</FormLabel>
                          </FormItem>
                        ))}
                        {(fieldConfig as any).otherOption?.enabled && (
                          <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                            <FormControl>
                              <Checkbox
                                checked={field.value?.includes((fieldConfig as any).otherOption?.optionValue || 'other')}
                                onCheckedChange={(checked) => {
                                  const otherValue = (fieldConfig as any).otherOption?.optionValue || 'other';
                                  const currentValue = field.value || [];
                                  if (checked) {
                                    field.onChange([...currentValue, otherValue]);
                                  } else {
                                    field.onChange(currentValue.filter((v: string) => v !== otherValue));
                                  }
                                }}
                              />
                            </FormControl>
                            <FormLabel className="font-normal">
                              {translateFieldLabel((fieldConfig as any).otherOption?.label || 'Other', isFrench ? 'fr' : 'en')}
                            </FormLabel>
                          </FormItem>
                        )}
                      </div>
                    );
                  case 'slider': {
                    const min = fieldConfig.min ?? 0;
                    const max = fieldConfig.max ?? 100;
                    const step = fieldConfig.step ?? 1;
                    const value = typeof field.value === 'number' ? field.value : (min + max) / 2;
                    return (
                      <div className="space-y-2 max-w-lg">
                        <UiSlider
                          value={[value]}
                          min={min}
                          max={max}
                          step={step}
                          onValueChange={(vals) => field.onChange(vals[0])}
                        />
                        <div className="text-sm text-muted-foreground">{value}</div>
                      </div>
                    );
                  }
                  case 'boolean-checkbox':
                    return <Checkbox checked={field.value} onCheckedChange={field.onChange} />;
                  case 'boolean-row':
                    return (
                      <div className="flex flex-row items-center justify-between gap-4 w-full">
                        <FormLabel className="flex-1 font-medium text-sm">
                          {translatedLabel}
                          {fieldConfig.validation?.required && (
                            <span className="text-destructive ml-1">*</span>
                          )}
                        </FormLabel>
                        <RadioGroup
                          onValueChange={(val) => field.onChange(val === 'true')}
                          value={field.value === true ? 'true' : field.value === false ? 'false' : undefined}
                          className="flex flex-row space-x-4 shrink-0"
                        >
                          <div className="flex items-center space-x-2">
                            <RadioGroupItem value="true" id={`${fieldConfig.id}-yes`} />
                            <Label htmlFor={`${fieldConfig.id}-yes`} className="cursor-pointer">{t.yes}</Label>
                          </div>
                          <div className="flex items-center space-x-2">
                            <RadioGroupItem value="false" id={`${fieldConfig.id}-no`} />
                            <Label htmlFor={`${fieldConfig.id}-no`} className="cursor-pointer">{t.no}</Label>
                          </div>
                        </RadioGroup>
                      </div>
                    );
                  case 'anonymous-toggle':
                    return (
                      <div className="flex items-center gap-3">
                        <Checkbox checked={!!field.value} onCheckedChange={field.onChange} />
                        <span className="text-sm">{translateFieldLabel("Submit anonymously", isFrench ? 'fr' : 'en')}</span>
                      </div>
                    );
                  case 'rating':
                    return <Rating field={field} />;
                  case 'nps':
                    return <NpsScale field={field} />;
                  case 'file-upload':
                    return <FileUploadField fieldConfig={fieldConfig} form={form} isFrench={isFrench} />;
                  case 'multi-text':
                    return <MultiTextField fieldConfig={fieldConfig} form={form} isFrench={isFrench} />;
                  case 'matrix-single':
                  case 'matrix-multiple':
                  case 'matrix-text':
                    return <MatrixField fieldConfig={fieldConfig} form={form} isFrench={isFrench} />;
                  case 'likert-scale':
                    return <LikertScaleField fieldConfig={fieldConfig} form={form} isFrench={isFrench} />;
                  case 'pain-scale':
                    return <PainScaleField fieldConfig={fieldConfig} form={form} isFrench={isFrench} />;
                  case 'ranking':
                    return <RankingField fieldConfig={fieldConfig} form={form} isFrench={isFrench} />;
                  case 'datetime':
                    return <DateTimeField fieldConfig={fieldConfig} form={form} isFrench={isFrench} />;
                  case 'color':
                    return <ColorPickerField fieldConfig={fieldConfig} form={form} isFrench={isFrench} />;
                  case 'range':
                    return <RangeField fieldConfig={fieldConfig} form={form} isFrench={isFrench} />;
                  case 'percentage':
                    return <PercentageField fieldConfig={fieldConfig} form={form} isFrench={isFrench} />;
                  case 'currency':
                    return <CurrencyField fieldConfig={fieldConfig} form={form} isFrench={isFrench} />;
                  case 'calculated':
                    return <CalculatedField fieldConfig={fieldConfig} form={form} isFrench={isFrench} />;
                  case 'logo':
                    return (
                      <div className={`flex w-full my-4 ${fieldConfig.alignment === 'left' ? 'justify-start' :
                        fieldConfig.alignment === 'right' ? 'justify-end' :
                          'justify-center'
                        }`}>
                        <img
                          src={fieldConfig.logoUrl || '/placeholder-logo.png'}
                          alt={fieldConfig.altText || 'Logo'}
                          className={`max-w-full h-auto object-contain ${fieldConfig.width
                            ? (fieldConfig.width.endsWith('%') || fieldConfig.width.endsWith('px') ? '' : 'w-48')
                            : 'w-48'
                            }`}
                          style={
                            fieldConfig.width && (fieldConfig.width.endsWith('%') || fieldConfig.width.endsWith('px'))
                              ? { width: fieldConfig.width }
                              : undefined
                          }
                        />
                      </div>
                    );
                  case 'text-block':
                    return (
                      <TextBlock
                        text={translateFieldLabel(fieldConfig.helperText || fieldConfig.label, isFrench ? 'fr' : 'en')}
                        tone={fieldConfig.tone}
                        icon={fieldConfig.icon}
                        className={fieldConfig.className}
                      />
                    );
                  case 'paypal-membership': {
                    // Extract payer name and email from other form fields so they
                    // appear in the PayPal merchant dashboard.
                    const emailField = allFields.find((f) => f.type === 'email');
                    const nameField = allFields.find(
                      (f) =>
                        f.type === 'text' &&
                        /name/i.test(f.label),
                    );
                    const payerEmail = emailField
                      ? String(watchedValues[emailField.id] ?? '')
                      : undefined;
                    const payerName = nameField
                      ? String(watchedValues[nameField.id] ?? '')
                      : undefined;
                    return (
                      <PayPalMembershipPayment
                        value={field.value}
                        onChange={(paymentData) => field.onChange(paymentData)}
                        disabled={isSubmitting}
                        payerName={payerName || undefined}
                        payerEmail={payerEmail || undefined}
                      />
                    );
                  }
                  case 'paypal-payment':
                    return (
                      <PayPalPayment
                        config={{
                          title: fieldConfig.paymentConfig?.title,
                          currency: fieldConfig.paymentConfig?.currency || 'CAD',
                          lineItems: fieldConfig.paymentConfig?.lineItems || [],
                          allowCustomItems: fieldConfig.paymentConfig?.allowCustomItems ?? true,
                          allowQuantityEdit: fieldConfig.paymentConfig?.allowQuantityEdit ?? true,
                          promoCodes: fieldConfig.paymentConfig?.promoCodes || [],
                          allowPromoCodes: fieldConfig.paymentConfig?.allowPromoCodes ?? false,
                          organizationName: fieldConfig.paymentConfig?.organizationName || 'SCAGO',
                          taxRate: fieldConfig.paymentConfig?.taxRate ?? 0,
                          taxLabel: fieldConfig.paymentConfig?.taxLabel || 'Tax',
                          generateReceipt: fieldConfig.paymentConfig?.generateReceipt ?? true,
                          generateQRTicket: fieldConfig.paymentConfig?.generateQRTicket ?? true,
                          receiptFooter: fieldConfig.paymentConfig?.receiptFooter,
                        }}
                        value={field.value}
                        onChange={(paymentData) => field.onChange(paymentData)}
                        disabled={isSubmitting}
                      />
                    );
                  default:
                    return <Input {...fieldWithValue} className="w-full sm:max-w-md" />;
                }
              })()}
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    );
  };

  return (
    <Card className={`w-full max-w-5xl mx-auto rounded-lg ${embedded ? 'border-0 bg-transparent p-0 shadow-none sm:p-1' : `border p-3 sm:p-5 md:p-6 shadow-sm ${cardShadowClass} max-sm:border-0 max-sm:bg-transparent max-sm:p-0 max-sm:shadow-none`}`} style={{ ['--ring' as any]: appearance.themeColor ? appearance.themeColor : undefined, ['--form-accent' as any]: appearance.themeColor || undefined }}>
      {(appearance.showTitle || survey.description || !hideLanguageToggle || survey.shareButtonEnabled) && (
      <CardHeader className="p-0">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
          <div className="min-w-0">
            {appearance.showTitle && (
              <CardTitle className={`${titleSizeClass} text-primary`}>{translateFormText(survey.title, isFrench ? 'fr' : 'en')}</CardTitle>
            )}
            <CardDescription className={appearance.showTitle ? "mt-1" : ""}>{survey.description ? translateFormText(survey.description, isFrench ? 'fr' : 'en') : null}</CardDescription>
          </div>
          <div className="flex items-center gap-2 shrink-0 self-start">
            {/* Language Toggle */}
            {!hideLanguageToggle && (
              <LanguageToggle
                isFrench={isFrench}
                onLanguageChange={setIsFrench}
                size="sm"
              />
            )}
            {survey.shareButtonEnabled && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={async () => {
                  const shareUrl = typeof window !== 'undefined' ? window.location.href : '';
                  const title = survey.shareTitle || t.shareTitle;
                  const text = survey.shareText || "I'd like your feedback—please fill out this survey.";
                  try {
                    if (navigator.share) {
                      await navigator.share({ title, text, url: shareUrl });
                    } else if (navigator.clipboard) {
                      await navigator.clipboard.writeText(shareUrl);
                      toast({ title: t.linkCopied, description: t.linkCopiedDesc });
                    }
                  } catch { }
                }}
                title={survey.shareTitle || t.shareTitle}
              >
                <Share2 className="h-4 w-4" />
                <span className="hidden sm:inline ml-2">{t.share}</span>
              </Button>
            )}
          </div>
        </div>
      </CardHeader>
      )}
      <CardContent className={`px-0 ${appearance.showTitle || survey.description || !hideLanguageToggle || survey.shareButtonEnabled ? 'mt-4 sm:mt-6' : ''}`}>
        {embedded && resumeOpen && (
          <div role="region" aria-label={isFrench ? 'Brouillon enregistré' : 'Saved draft'} className="mb-6 rounded-lg border bg-muted/40 p-4">
            <p className="text-sm font-medium">{survey.resumeSettings?.resumeTitle || (isFrench ? 'Reprendre votre brouillon?' : 'Resume your saved progress?')}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {survey.resumeSettings?.resumeDescription || (isFrench ? 'Nous avons trouvé un brouillon enregistré.' : 'We found a saved draft. Continue where you left off or start over.')}
            </p>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <Button type="button" size="sm" className="w-full sm:w-auto" onClick={() => { setResumeOpen(false); if (pendingDraft) { form.reset(pendingDraft); setPendingDraft(null); } }}>
                {survey.resumeSettings?.continueLabel || (isFrench ? 'Continuer' : 'Continue')}
              </Button>
              <Button type="button" size="sm" variant="secondary" className="w-full sm:w-auto" onClick={() => { setResumeOpen(false); clearDraft(); setPendingDraft(null); }}>
                {survey.resumeSettings?.startOverLabel || (isFrench ? 'Recommencer' : 'Start over')}
              </Button>
            </div>
          </div>
        )}
        {survey.saveProgressEnabled && (
          <div className="mb-6 text-sm text-muted-foreground">
            {t.progressSaved}
          </div>
        )}
        <Form {...form}>
          <FormMessageTranslationContext.Provider value={isFrench ? translateValidationMessage : identityMessage}>
          <form
            ref={formRootRef as any}
            onSubmit={(event) => {
              // Enter on an earlier step moves forward instead of submitting.
              if (!isLastStep) {
                event.preventDefault();
                void goNext();
                return;
              }
              return form.handleSubmit(onSubmit, onInvalid)(event);
            }}
            className={multiStep ? 'space-y-8 scroll-mt-6' : 'space-y-10'}
          >
            {multiStep && (
              <div className="space-y-2.5">
                <div className="flex items-baseline justify-between gap-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  <span>{isFrench ? `Étape ${step + 1} sur ${stepCount}` : `Step ${step + 1} of ${stepCount}`}</span>
                  {step < stepCount - 1 && (
                    <span className="truncate normal-case tracking-normal">
                      {isFrench ? 'Ensuite : ' : 'Next: '}
                      {translateSectionTitle(survey.sections[step + 1]?.title || '', isFrench ? 'fr' : 'en')}
                    </span>
                  )}
                </div>
                <div className="flex gap-1.5" aria-hidden="true">
                  {survey.sections.map((section: any, index: number) => (
                    <div
                      key={section.id}
                      className={`h-1.5 flex-1 rounded-full transition-colors duration-300 ${index <= step ? '' : 'bg-muted'}`}
                      style={index <= step ? { background: appearance.themeColor || 'hsl(var(--primary))' } : undefined}
                    />
                  ))}
                </div>
              </div>
            )}
            {/* Honeypot: off-screen and skipped by keyboard and screen readers,
                so only bots fill it. Deliberately not a react-hook-form field. */}
            <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', top: 'auto', width: 1, height: 1, overflow: 'hidden' }}>
              <label htmlFor="hp_check_field">Leave this field empty</label>
              <input ref={honeypotRef} id="hp_check_field" name="hp_check_field" type="text" tabIndex={-1} autoComplete="off" defaultValue="" />
            </div>
            {survey.sections.map((section: any, sectionIndex: number) => {
              const anonField = (section.fields || []).find((f: any) => f.type === 'anonymous-toggle');
              const isAnonymous = anonField ? !!(watchedValues as any)[anonField.id] : false;
              // Engagement gating: if this is the V2 engagement section, hide all except visitType until selected
              const isEngagementSection = section.id === 'v2-hospital-engagement-section';
              const visitTypeValue = (watchedValues as any)['visitType'];
              const hideUntilVisitType = isEngagementSection && (!visitTypeValue || (Array.isArray(visitTypeValue) && visitTypeValue.length === 0));
              return (
                <Card
                  key={section.id}
                  hidden={multiStep && sectionIndex !== step}
                  className={multiStep
                    ? 'min-w-0 border-0 bg-transparent p-0 shadow-none animate-in fade-in-0 slide-in-from-right-2 duration-300'
                    : 'min-w-0 rounded-lg border p-4 sm:p-5 shadow-sm transition-shadow duration-300 ease-out md:hover:shadow-md'}
                >
                  <CardHeader className="p-0">
                    <CardTitle className={`${sectionTitleSizeClass} font-semibold text-primary`}>{translateSectionTitle(section.title, isFrench ? 'fr' : 'en')}</CardTitle>
                    {section.description && (
                      <CardDescription className="mt-2">{translateFormText(section.description, isFrench ? 'fr' : 'en')}</CardDescription>
                    )}
                  </CardHeader>
                  <CardContent className={multiStep ? 'px-0 mt-5 sm:mt-6' : 'px-0 sm:px-2 mt-4 sm:mt-6'}>
                    <div className={multiStep ? 'space-y-6 [&_*]:!max-w-none' : 'space-y-8'}>
                      {hideUntilVisitType && (
                        <div className="text-sm text-muted-foreground">
                          {t.selectEncounter}
                        </div>
                      )}
                      {(section.fields || []).map((field: FieldDef) => {
                        // In engagement section: only show visitType until a selection is made
                        if (isEngagementSection && hideUntilVisitType && field.id !== 'visitType') {
                          return null;
                        }
                        // Always show the anonymous toggle itself
                        if (field.type === 'anonymous-toggle') {
                          const fieldDef = fieldMap.get(field.id);
                          return fieldDef ? (
                            <div key={fieldDef.id} id={`field-${fieldDef.id}`} className={labelSizeClass}>{renderField(fieldDef, form, isFrench)}</div>
                          ) : null;
                        }
                        if (isAnonymous) {
                          return null;
                        }
                        if (field.type === 'group') {
                          return (
                            <div key={field.id} className={multiStep ? 'grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-5' : 'grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6'}>
                              {field.fields?.map((subField) => {
                                const subFieldDef = fieldMap.get(subField.id);
                                if (!subFieldDef || !shouldShowField(subFieldDef)) return null;
                                return (
                                  <div key={subFieldDef.id} id={`field-${subFieldDef.id}`} className={labelSizeClass}>
                                    {renderField(subFieldDef, form, isFrench)}
                                  </div>
                                );
                              })}
                            </div>
                          );
                        }
                        const fieldDef = fieldMap.get(field.id);
                        if (!fieldDef || !shouldShowField(fieldDef)) return null;

                        // Check if this field has an automatic "other option" configured
                        const hasOtherOption = (fieldDef as any).otherOption?.enabled &&
                          (fieldDef as any).otherOption?.optionValue &&
                          ['select', 'radio', 'checkbox'].includes(fieldDef.type);

                        // If it has other option, we need to check if it should be shown
                        const showOtherField = hasOtherOption && (() => {
                          const mainValue = form.watch(fieldDef.id);
                          const triggerValue = (fieldDef as any).otherOption.optionValue;

                          if (fieldDef.type === 'checkbox' && Array.isArray(mainValue)) {
                            return mainValue.includes(triggerValue);
                          }
                          return mainValue === triggerValue;
                        })();

                        const otherFieldId = `${fieldDef.id}_otherValue`;

                        return (
                          <div key={fieldDef.id} className="space-y-3">
                            <div id={`field-${fieldDef.id}`} className={labelSizeClass}>
                              {renderField(fieldDef, form, isFrench)}
                            </div>
                            {showOtherField && (
                              <div id={`field-${otherFieldId}`} className={labelSizeClass}>
                                <FormField
                                  control={form.control}
                                  name={otherFieldId}
                                  render={({ field: otherField }) => (
                                    <FormItem>
                                      <FormLabel>
                                        {translateFieldLabel(
                                          (fieldDef as any).otherOption?.label || 'Please specify',
                                          isFrench ? 'fr' : 'en'
                                        )}
                                      </FormLabel>
                                      <FormControl>
                                        {(fieldDef as any).otherOption.fieldType === 'textarea' ? (
                                          <Textarea
                                            {...otherField}
                                            placeholder={translateFieldLabel(
                                              (fieldDef as any).otherOption.placeholder || 'Enter details...',
                                              isFrench ? 'fr' : 'en'
                                            )}
                                            className="w-full sm:max-w-2xl"
                                          />
                                        ) : (
                                          <Input
                                            {...otherField}
                                            placeholder={translateFieldLabel(
                                              (fieldDef as any).otherOption.placeholder || 'Enter details...',
                                              isFrench ? 'fr' : 'en'
                                            )}
                                            className="w-full sm:max-w-md"
                                          />
                                        )}
                                      </FormControl>
                                      <FormMessage />
                                    </FormItem>
                                  )}
                                />
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </CardContent>
                </Card>
              );
            })}

            {multiStep ? (
              <CardFooter className="flex flex-col-reverse gap-3 border-t px-0 pt-6 sm:flex-row sm:items-center sm:justify-between">
                {step > 0 ? (
                  <Button type="button" variant="ghost" size="lg" onClick={() => goToStep(step - 1)} className="w-full sm:w-auto">
                    <ArrowLeft className="mr-2 h-4 w-4" aria-hidden="true" />
                    {isFrench ? 'Retour' : 'Back'}
                  </Button>
                ) : <span className="hidden sm:block" />}
                {isLastStep ? (
                  <Button key="submit" type="submit" disabled={isSubmitting} size="lg" className="w-full whitespace-normal sm:w-auto sm:min-w-40">
                    {isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    {survey.submitButtonLabel ? translateFormText(survey.submitButtonLabel, isFrench ? 'fr' : 'en') : t.submit}
                  </Button>
                ) : (
                  <Button
                    key="continue"
                    type="button"
                    size="lg"
                    onClick={(event) => {
                      // Never let this click turn into a submit once the next step renders.
                      event.preventDefault();
                      void goNext();
                    }}
                    className="w-full sm:w-auto sm:min-w-40"
                  >
                    {isFrench ? 'Continuer' : 'Continue'}
                    <ArrowRight className="ml-2 h-4 w-4" aria-hidden="true" />
                  </Button>
                )}
              </CardFooter>
            ) : (
            <CardFooter className="px-0 pt-6 sm:pt-8 flex justify-center">
              <div className="flex w-full flex-col items-stretch gap-3 sm:w-auto sm:flex-row sm:items-center">
                <Button type="submit" disabled={isSubmitting} size="lg" className="w-full whitespace-normal sm:w-auto sm:min-w-32">
                  {isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {survey.submitButtonLabel ? translateFormText(survey.submitButtonLabel, isFrench ? 'fr' : 'en') : t.submit}
                </Button>
                {survey.saveProgressEnabled && (
                  <Button type="button" variant="secondary" onClick={clearDraft} className="w-full whitespace-normal sm:w-auto">{t.clearProgress}</Button>
                )}
              </div>
            </CardFooter>
            )}

            {submitErrors.length > 0 && !multiStep && (
              <div className="px-0">
                <Card className="mt-4 border-destructive/30">
                  <CardHeader className="pb-2">
                    <CardTitle className="text-destructive">{t.missingInfo}</CardTitle>
                    <CardDescription>{submitErrors.length > 1 ? t.completeFieldsPlural : t.completeFields}.</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    {(showAllMissing ? submitErrors : submitErrors.slice(0, 10)).map((e) => (
                      <button
                        key={e.id}
                        type="button"
                        onClick={() => {
                          const el = document.getElementById(`field-${e.id}`);
                          if (el) {
                            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                          }
                        }}
                        className="block text-left underline underline-offset-2"
                        aria-label={`${isFrench ? 'Aller à' : 'Scroll to'} ${e.label}`}
                      >
                        {e.label}
                      </button>
                    ))}
                    {submitErrors.length > 10 && (
                      <div>
                        <Button type="button" variant="ghost" size="sm" onClick={() => setShowAllMissing((v) => !v)}>
                          {showAllMissing ? t.showLess : `${t.showAll} (${submitErrors.length})`}
                        </Button>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>
            )}
          </form>
          </FormMessageTranslationContext.Provider>
        </Form>
      </CardContent>
      <Dialog open={resumeOpen && !embedded} onOpenChange={setResumeOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{survey.resumeSettings?.resumeTitle || 'Resume your saved progress?'}</DialogTitle>
            <DialogDescription>
              {survey.resumeSettings?.resumeDescription || 'We found a saved draft. Continue where you left off or start over.'}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0">
            {survey.resumeSettings?.showStartOver !== false && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setResumeOpen(false);
                  clearDraft();
                  setPendingDraft(null);
                  toast({ title: survey.resumeSettings?.startOverLabel || 'Start over', description: 'Saved draft cleared.' });
                }}
              >
                {survey.resumeSettings?.startOverLabel || (isFrench ? 'Recommencer' : 'Start over')}
              </Button>
            )}
            {survey.resumeSettings?.showContinue !== false && (
              <Button
                type="button"
                onClick={() => {
                  setResumeOpen(false);
                  if (pendingDraft) {
                    form.reset(pendingDraft);
                    setPendingDraft(null);
                  }
                  toast({ title: survey.resumeSettings?.continueLabel || 'Continue', description: 'Your progress has been restored.' });
                }}
              >
                {survey.resumeSettings?.continueLabel || (isFrench ? 'Continuer' : 'Continue')}
              </Button>
            )}
            {survey.resumeSettings?.showStartOver === false && survey.resumeSettings?.showContinue === false && (
              <Button
                type="button"
                onClick={() => {
                  setResumeOpen(false);
                  if (pendingDraft) {
                    form.reset(pendingDraft);
                    setPendingDraft(null);
                  }
                  toast({ title: 'Continue', description: 'Your progress has been restored.' });
                }}
              >
                Continue
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
